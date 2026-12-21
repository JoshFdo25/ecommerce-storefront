import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import crypto from 'crypto';
import { db } from '../db';
import { customers, customerProfiles } from '../db/schema';
import { eq, sql, and } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { sendEmail, EmailDeliveryError } from '../lib/email';
import { migrateGuestCartToCustomer } from '../lib/cart';
import {
    timingSafeEqualStrings,
    DUMMY_BCRYPT_HASH,
    enforceMinimumResponseTime,
} from '../lib/crypto';
import { executeCustomerRefreshRotation } from '../lib/customerRefresh';
import { getStripeClient, sanitizeErrorForLog } from '../lib/stripe';
import {
    signCustomerAccessToken,
    setCustomerCookies,
    clearCustomerCookies,
    clearStaffCookies,
    shouldIncludeTokensInBody,
    registerCustomerSession,
    revokeCustomerRefreshToken,
    revokeAllCustomerSessions,
    blacklistCustomerAccessToken,
    revokeStaffRefreshToken,
    blacklistStaffAccessToken,
    consumeMatchingResetToken,
} from '../lib/sessions';

const generateCustomerTokens = (customer: { id: string; email: string }) => {
    const accessToken = signCustomerAccessToken(customer);
    const refreshToken = crypto.randomBytes(40).toString('hex');
    return { accessToken, refreshToken };
};

const isPostgresUniqueViolation = (error: any): boolean => {
    return error?.code === '23505' || error?.cause?.code === '23505';
};

const PAYMENT_INTENT_ID_REGEX = /^pi_[A-Za-z0-9_]+$/;

/**
 * Links a paid/processing guest order (and its inventory reservations) to a customer
 * inside an active DB transaction (H4). Returns the claimed order ID if matched.
 */
async function claimSettledGuestOrderInTx(
    tx: any,
    customerId: string,
    email: string,
    paymentIntentId: string,
    includeStripeVerifiedUnpaid = false
): Promise<string | null> {
    if (!PAYMENT_INTENT_ID_REGEX.test(paymentIntentId)) {
        return null;
    }

    const allowedStatuses = includeStripeVerifiedUnpaid
        ? ['paid', 'processing', 'partially_refunded', 'unpaid']
        : ['paid', 'processing', 'partially_refunded'];

    const linkedOrder = await tx.execute(sql`
        UPDATE orders
        SET customer_id = ${customerId}::uuid,
            updated_at = NOW()
        WHERE stripe_payment_intent_id = ${paymentIntentId}
          AND LOWER(shipping_address->>'email') = ${email}
          AND customer_id IS NULL
          AND status != 'cancelled'
          AND payment_status = ANY(ARRAY[${sql.join(allowedStatuses.map((s) => sql`${s}`), sql`, `)}])
        RETURNING id
    `);
    const claimedOrderId = linkedOrder.rows[0]?.id ? String(linkedOrder.rows[0].id) : null;
    if (claimedOrderId) {
        await tx.execute(sql`
            UPDATE inventory_reservations
            SET customer_id = ${customerId}::uuid
            WHERE order_id = ${claimedOrderId}::uuid
              AND customer_id IS NULL
        `);
    }
    return claimedOrderId;
}

/**
 * Slow-webhook guest claiming fallback (M3):
 * When a guest completes payment and immediately signs in or verifies email before the
 * Stripe webhook finishes committing `payment_status = 'paid' | 'processing'`, verify the
 * live PaymentIntent status directly with Stripe (outside any DB lock) before linking.
 * Unpaid/abandoned orders are still strictly refused.
 */
async function claimGuestOrderWithSlowWebhookFallback(
    customerId: string,
    email: string,
    paymentIntentId: string
): Promise<void> {
    if (!PAYMENT_INTENT_ID_REGEX.test(paymentIntentId)) {
        return;
    }

    try {
        const candidateRes = await db.execute(sql`
            SELECT id, total_amount, currency
            FROM orders
            WHERE stripe_payment_intent_id = ${paymentIntentId}
              AND LOWER(shipping_address->>'email') = ${email}
              AND customer_id IS NULL
              AND status != 'cancelled'
              AND payment_status = 'unpaid'
            LIMIT 1
        `);
        const candidate = candidateRes.rows[0] as
            | { id: string; total_amount: number | string; currency?: string | null }
            | undefined;
        if (!candidate) {
            return;
        }

        const stripe = getStripeClient();
        const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
        const expectedTotal = Number(candidate.total_amount);
        const expectedCurrency = String(candidate.currency || 'usd').toLowerCase();
        const actualCurrency = String(pi.currency || '').toLowerCase();
        const amountReceived = Number(pi.amount_received || pi.amount || 0);

        const isConfirmedByStripe =
            (pi.status === 'succeeded' &&
                actualCurrency === expectedCurrency &&
                amountReceived >= expectedTotal) ||
            (pi.status === 'processing' && actualCurrency === expectedCurrency);

        if (!isConfirmedByStripe) {
            return;
        }

        await db.transaction(async (tx) => {
            await claimSettledGuestOrderInTx(tx, customerId, email, paymentIntentId, true);
        });
    } catch (err) {
        console.warn('[CustomerAuth] Slow-webhook guest order claim verification skipped:', {
            paymentIntentId,
            error: sanitizeErrorForLog(err),
        });
    }
}

/**
 * Prevents dual-session cookie collisions: when a customer signs in on a browser
 * that still holds an active staff session, revoke and clear the staff session too.
 */
const clearOpposingStaffSession = async (req: Request, res: Response): Promise<void> => {
    const existingStaffRefresh = req.cookies?.staff_refresh_token;
    if (existingStaffRefresh) {
        const hashedStaffRefresh = crypto.createHash('sha256').update(existingStaffRefresh).digest('hex');
        await revokeStaffRefreshToken(hashedStaffRefresh);
    }
    const existingStaffAccess = req.cookies?.storefront_staff_token;
    if (existingStaffAccess) {
        await blacklistStaffAccessToken(existingStaffAccess);
    }
    clearStaffCookies(res);
};

export const register = async (req: Request, res: Response) => {
    try {
        const { password, firstName, lastName } = req.body;
        const email = String(req.body.email).trim().toLowerCase();

        const [existingCustomer] = await db
            .select({ id: customers.id })
            .from(customers)
            .where(eq(customers.email, email))
            .limit(1);

        if (existingCustomer) {
            return res.status(409).json({ error: 'Email already in use' });
        }

        const otp = crypto.randomInt(100000, 1000000).toString();
        const passwordHash = await bcrypt.hash(password, 12);

        const pendingCustomer = {
            email,
            passwordHash,
            firstName,
            lastName
        };

        const pipeline = redisClient.pipeline();
        pipeline.set(`pending_customer:${email}`, JSON.stringify({ otp, user: pendingCustomer }), 'EX', 900); // 15 mins
        pipeline.del(`pending_customer_attempts:${email}`);
        await pipeline.exec();

        try {
            await sendEmail({
                to: email,
                subject: 'Verify your Acme Store account',
                html: `<h2>Welcome to Acme Store!</h2><p>Your verification code is: <strong>${otp}</strong></p><p>This code expires in 15 minutes.</p>`
            });
        } catch (emailErr) {
            await redisClient.del(`pending_customer:${email}`, `pending_customer_attempts:${email}`).catch(() => {});
            throw emailErr;
        }

        return res.status(200).json({ message: 'OTP sent to email' });
    } catch (error) {
        if (error instanceof EmailDeliveryError) {
            return res.status(503).json({
                error: 'Unable to send verification email right now. Please try again shortly.'
            });
        }
        console.error('Customer Registration Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const verifyEmail = async (req: Request, res: Response) => {
    const email = String(req.body.email).trim().toLowerCase();
    const pendingKey = `pending_customer:${email}`;
    const lockKey = `pending_customer_lock:${email}`;
    let lockAcquired = false;
    let consumedPendingStr: string | null = null;
    let remainingPendingTtl = 900;

    try {
        const { otp, guestSessionId, paymentIntentId } = req.body;

        const pendingStr = await redisClient.get(pendingKey);
        if (!pendingStr) {
            return res.status(400).json({ error: 'OTP expired or invalid' });
        }

        const MAX_OTP_ATTEMPTS = 5;
        const pendingData = JSON.parse(pendingStr);
        if (!timingSafeEqualStrings(String(pendingData.otp), String(otp))) {
            const attemptsKey = `pending_customer_attempts:${email}`;
            const attempts = await redisClient.incr(attemptsKey);
            if (attempts === 1) {
                await redisClient.expire(attemptsKey, 900);
            }
            if (attempts >= MAX_OTP_ATTEMPTS) {
                await redisClient.del(pendingKey, attemptsKey);
                return res.status(429).json({
                    error: 'Too many invalid verification attempts. Please request a new verification code.'
                });
            }
            return res.status(400).json({
                error: 'Incorrect OTP',
                attemptsRemaining: MAX_OTP_ATTEMPTS - attempts,
            });
        }

        // Prevent TOCTOU duplicate creation on concurrent double-clicks:
        // Acquire a short NX claim lock, capture remaining TTL, then atomically consume via GETDEL.
        const lockResult = await redisClient.set(lockKey, '1', 'EX', 30, 'NX');
        if (lockResult !== 'OK') {
            return res.status(409).json({ error: 'Verification is already in progress. Please wait a moment.' });
        }
        lockAcquired = true;

        const ttl = await redisClient.ttl(pendingKey);
        if (ttl > 0) {
            remainingPendingTtl = ttl;
        }

        consumedPendingStr = await redisClient.getdel(pendingKey);
        if (!consumedPendingStr) {
            return res.status(400).json({ error: 'OTP expired or invalid' });
        }

        const consumedData = JSON.parse(consumedPendingStr);
        const { passwordHash, firstName, lastName } = consumedData.user;

        // Transaction to create Customer and Customer Profile
        let claimedGuestOrderId: string | null = null;
        const newCustomer = await db.transaction(async (tx) => {
            const [customer] = await tx
                .insert(customers)
                .values({ email, passwordHash })
                .returning({ id: customers.id, email: customers.email });

            if (!customer) {
                throw new Error('Failed to create customer account');
            }

            await tx.insert(customerProfiles).values({
                customerId: customer.id,
                firstName: firstName || null,
                lastName: lastName || null,
            });

            // Link specific paid/processing guest order if requested (H4: never claim unpaid abandoned pending orders)
            if (paymentIntentId) {
                claimedGuestOrderId = await claimSettledGuestOrderInTx(
                    tx,
                    customer.id,
                    email,
                    String(paymentIntentId)
                );
            }

            return customer;
        });

        // Slow-webhook fallback: verify live Stripe PI outside DB lock if webhook hasn't committed yet (M3)
        if (paymentIntentId && !claimedGuestOrderId) {
            await claimGuestOrderWithSlowWebhookFallback(newCustomer.id, email, String(paymentIntentId));
        }

        // Consumed cleanly — clear attempts counter and prevent restoration in catch
        consumedPendingStr = null;
        await redisClient.del(`pending_customer_attempts:${email}`);

        const { accessToken, refreshToken } = generateCustomerTokens(newCustomer);
        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await registerCustomerSession(newCustomer.id, hashedToken);

        // Guest Cart Migration logic
        if (guestSessionId) {
            await migrateGuestCartToCustomer(newCustomer.id, guestSessionId);
        }

        await clearOpposingStaffSession(req, res);
        setCustomerCookies(res, accessToken, refreshToken);

        const userPayload = {
            id: newCustomer.id,
            role: 'customer',
            email: newCustomer.email,
            firstName,
            lastName
        };

        return res.status(201).json(
            shouldIncludeTokensInBody(req)
                ? { accessToken, refreshToken, user: userPayload }
                : { user: userPayload }
        );
    } catch (error) {
        if (isPostgresUniqueViolation(error)) {
            await redisClient.del(`pending_customer_attempts:${email}`).catch(() => {});
            return res.status(409).json({ error: 'Email already in use' });
        }
        // Restore pending OTP preserving its remaining TTL on transient DB/infra failure
        if (consumedPendingStr) {
            await redisClient.set(pendingKey, consumedPendingStr, 'EX', Math.max(1, remainingPendingTtl)).catch(() => {});
        }
        console.error('Customer Verify Email Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    } finally {
        if (lockAcquired) {
            await redisClient.del(lockKey).catch(() => {});
        }
    }
};

export const login = async (req: Request, res: Response) => {
    try {
        const { password, guestSessionId, paymentIntentId } = req.body;
        const email = String(req.body.email).trim().toLowerCase();

        // Single LEFT JOIN projection (R3 L3): halves DB round-trips and avoids loading shippingAddress JSONB
        const [customerRow] = await db
            .select({
                id: customers.id,
                email: customers.email,
                passwordHash: customers.passwordHash,
                isActive: customers.isActive,
                isDeleted: customers.isDeleted,
                firstName: customerProfiles.firstName,
                lastName: customerProfiles.lastName,
                avatarUrl: customerProfiles.avatarUrl,
            })
            .from(customers)
            .leftJoin(customerProfiles, eq(customerProfiles.customerId, customers.id))
            .where(eq(customers.email, email))
            .limit(1);

        // Always execute cost-12 bcrypt comparison to neutralize email enumeration timing side-channels
        const isValidPassword = await bcrypt.compare(
            password,
            customerRow?.passwordHash || DUMMY_BCRYPT_HASH
        );

        if (!customerRow || customerRow.isDeleted || !customerRow.isActive || !isValidPassword) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const { accessToken, refreshToken } = generateCustomerTokens({
            id: customerRow.id,
            email: customerRow.email,
        });
        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await registerCustomerSession(customerRow.id, hashedToken);

        // Link paid/processing guest order atomically if requested (H4, M3 slow-webhook fallback)
        if (paymentIntentId) {
            const claimedOrderId = await db.transaction(async (tx) => {
                return await claimSettledGuestOrderInTx(tx, customerRow.id, email, String(paymentIntentId));
            });
            if (!claimedOrderId) {
                await claimGuestOrderWithSlowWebhookFallback(customerRow.id, email, String(paymentIntentId));
            }
        }

        // Guest Cart Migration
        if (guestSessionId) {
            await migrateGuestCartToCustomer(customerRow.id, guestSessionId);
        }

        await clearOpposingStaffSession(req, res);
        setCustomerCookies(res, accessToken, refreshToken);

        const userPayload = {
            id: customerRow.id,
            role: 'customer',
            email: customerRow.email,
            firstName: customerRow.firstName,
            lastName: customerRow.lastName,
            avatarUrl: customerRow.avatarUrl
        };

        return res.json(
            shouldIncludeTokensInBody(req)
                ? { accessToken, refreshToken, user: userPayload }
                : { user: userPayload }
        );
    } catch (error) {
        console.error('Customer Login Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const refresh = async (req: Request, res: Response) => {
    try {
        const { refreshToken, guestSessionId } = req.body || {};
        const incomingGuestId = guestSessionId || (req.query?.guestSessionId as string);
        const tokenToVerify = refreshToken || req.cookies?.customer_refresh_token;

        if (!tokenToVerify) {
            clearCustomerCookies(res);
            return res.status(400).json({ error: 'Missing refresh token' });
        }

        const result = await executeCustomerRefreshRotation(tokenToVerify, res, incomingGuestId);
        if (!result.ok) {
            return res.status(result.status).json({ error: result.error });
        }

        return res.json(
            shouldIncludeTokensInBody(req)
                ? result.payload
                : { user: result.payload.user }
        );
    } catch (error) {
        console.error('Customer Refresh Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const forgotPassword = async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
        const email = String(req.body.email).trim().toLowerCase();
        const [customer] = await db
            .select({
                id: customers.id,
                isActive: customers.isActive,
                isDeleted: customers.isDeleted,
            })
            .from(customers)
            .where(eq(customers.email, email))
            .limit(1);

        if (customer && !customer.isDeleted && customer.isActive) {
            const token = crypto.randomBytes(32).toString('hex');
            const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

            await redisClient.set(`customer_reset:${email}`, hashedToken, 'EX', 900); // 15 mins

            const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
            const resetLink = `${frontendUrl}/reset-password?token=${token}&email=${encodeURIComponent(email)}`;

            try {
                await sendEmail({
                    to: email,
                    subject: 'Customer Password Reset Request',
                    html: `<p>Click <a href="${resetLink}">here</a> to reset your password. This link expires in 15 minutes.</p>`
                });
            } catch (emailErr) {
                await redisClient.del(`customer_reset:${email}`).catch(() => {});
                throw emailErr;
            }
        }

        await enforceMinimumResponseTime(startedAt);
        return res.json({ message: 'If an account with that email exists, we sent a password reset link.' });
    } catch (error) {
        if (error instanceof EmailDeliveryError) {
            return res.status(503).json({
                error: 'Unable to send password reset email right now. Please try again shortly.'
            });
        }
        console.error('Customer Forgot Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const resetPassword = async (req: Request, res: Response) => {
    const email = String(req.body.email).trim().toLowerCase();
    const resetKey = `customer_reset:${email}`;
    const hashedToken = crypto.createHash('sha256').update(req.body.token).digest('hex');
    let consumedTtlSec = 0;

    try {
        const { newPassword } = req.body;

        const { consumed, remainingTtlSec } = await consumeMatchingResetToken(resetKey, hashedToken);
        if (!consumed) {
            return res.status(400).json({ error: 'Invalid or expired reset token' });
        }
        consumedTtlSec = remainingTtlSec;

        const newPasswordHash = await bcrypt.hash(newPassword, 12);
        const [updatedCustomer] = await db
            .update(customers)
            .set({ passwordHash: newPasswordHash, updatedAt: new Date() })
            .where(
                and(
                    eq(customers.email, email),
                    eq(customers.isActive, true),
                    eq(customers.isDeleted, false)
                )
            )
            .returning({ id: customers.id });

        // Token was legitimately evaluated against DB — do not restore on post-check failure
        consumedTtlSec = 0;

        if (!updatedCustomer?.id) {
            return res.status(400).json({ error: 'Invalid or expired reset token' });
        }

        // Immediately revoke all existing customer refresh & access tokens across all devices
        await revokeAllCustomerSessions(updatedCustomer.id, false);
        clearCustomerCookies(res);

        return res.json({ message: 'Password has been reset successfully.' });
    } catch (error) {
        // Restore reset token only if a transient infrastructure error occurred before DB commit
        if (consumedTtlSec > 0) {
            await redisClient.set(resetKey, hashedToken, 'EX', consumedTtlSec).catch(() => {});
        }
        console.error('Customer Reset Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const logout = async (req: Request, res: Response) => {
    try {
        const refreshToken =
            req.body?.refreshToken ||
            req.cookies?.customer_refresh_token;

        if (refreshToken) {
            const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
            await revokeCustomerRefreshToken(hashedToken);
        }

        const accessToken =
            req.headers.authorization?.split(' ')[1] ||
            req.cookies?.storefront_customer_token;
        await blacklistCustomerAccessToken(accessToken);

        clearCustomerCookies(res);
        return res.json({ message: 'Customer logged out successfully' });
    } catch (error) {
        console.error('Customer Logout Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

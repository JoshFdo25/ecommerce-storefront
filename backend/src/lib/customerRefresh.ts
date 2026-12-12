import type { Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { db } from '../db';
import { customers, customerProfiles } from '../db/schema';
import { eq } from 'drizzle-orm';
import { redisClient } from './redis';
import { migrateGuestCartToCustomer } from './cart';
import {
    signCustomerAccessToken,
    rotateCustomerSession,
    revokeAllCustomerSessions,
    detectAndHandleCustomerRefreshReuse,
    isTokenIssuedBeforeRevocation,
    setCustomerCookies,
    clearCustomerCookies,
} from './sessions';

export interface CustomerRefreshPayload {
    accessToken: string;
    refreshToken: string;
    user: {
        id: string;
        role: 'customer';
        email: string;
        firstName?: string | null;
        lastName?: string | null;
        avatarUrl?: string | null;
    };
}

export type CustomerRefreshResult =
    | { ok: true; payload: CustomerRefreshPayload }
    | { ok: false; status: 401; error: string };

/**
 * Shared customer refresh token rotation flow used by both POST /api/v1/auth/refresh
 * and optionalCustomerAuth fallback so refresh tokens are ALWAYS rotated consistently,
 * honor the 30s multi-tab concurrency grace window, and enforce token-family reuse detection.
 */
export async function executeCustomerRefreshRotation(
    rawRefreshToken: string,
    res: Response,
    incomingGuestId?: string
): Promise<CustomerRefreshResult> {
    const hashedToken = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');

    // 1. Idempotent 30s multi-tab concurrency check (honoring active, revoked & logout status)
    const cachedRotation = await redisClient.get(`customer_rotated:${hashedToken}`);
    if (cachedRotation) {
        try {
            const rotationData = JSON.parse(cachedRotation) as CustomerRefreshPayload;
            const rotatedUserId = rotationData.user?.id;
            const rotatedNewHash = rotationData.refreshToken
                ? crypto.createHash('sha256').update(rotationData.refreshToken).digest('hex')
                : null;

            if (rotatedUserId) {
                const keys = [
                    `customer_active:${rotatedUserId}`,
                    `customer_revoked_before:${rotatedUserId}`,
                    ...(rotatedNewHash ? [`customer_refresh:${rotatedNewHash}`] : []),
                ];
                const [activeFlag, revokedBefore, activeNewSessionOwner] = await redisClient.mget(...keys);

                const sessionStillValid =
                    activeFlag !== '0' &&
                    (!rotatedNewHash || activeNewSessionOwner === rotatedUserId);

                let issuedBeforeRevocation = false;
                if (revokedBefore && rotationData.accessToken) {
                    const decodedCached = jwt.decode(rotationData.accessToken) as { iat?: number; iatMs?: number } | null;
                    issuedBeforeRevocation = decodedCached
                        ? isTokenIssuedBeforeRevocation(decodedCached, revokedBefore)
                        : true;
                }

                if (!sessionStillValid || issuedBeforeRevocation) {
                    await redisClient.del(`customer_rotated:${hashedToken}`);
                    clearCustomerCookies(res);
                    return { ok: false, status: 401, error: 'Invalid or expired refresh token' };
                }
            }

            if (incomingGuestId && rotatedUserId) {
                await migrateGuestCartToCustomer(rotatedUserId, incomingGuestId);
            }
            setCustomerCookies(res, rotationData.accessToken, rotationData.refreshToken);
            return { ok: true, payload: rotationData };
        } catch {
            // Ignore malformed cache entries and fall through
        }
    }

    // 2. Active refresh token lookup
    const customerId = await redisClient.get(`customer_refresh:${hashedToken}`);
    if (!customerId) {
        // Detect replay of an already-rotated token past the 30s grace window & revoke token family
        await detectAndHandleCustomerRefreshReuse(hashedToken);
        clearCustomerCookies(res);
        return { ok: false, status: 401, error: 'Invalid or expired refresh token' };
    }

    const [customer] = await db
        .select()
        .from(customers)
        .where(eq(customers.id, customerId))
        .limit(1);

    if (!customer || customer.isDeleted || !customer.isActive) {
        await revokeAllCustomerSessions(customerId, true);
        clearCustomerCookies(res);
        return { ok: false, status: 401, error: 'Customer account not found or disabled' };
    }

    if (incomingGuestId) {
        await migrateGuestCartToCustomer(customer.id, incomingGuestId);
    }

    const [profile] = await db
        .select()
        .from(customerProfiles)
        .where(eq(customerProfiles.customerId, customer.id))
        .limit(1);

    const newAccessToken = signCustomerAccessToken(customer);
    const newRefreshToken = crypto.randomBytes(40).toString('hex');
    const newHashedToken = crypto.createHash('sha256').update(newRefreshToken).digest('hex');

    const responsePayload: CustomerRefreshPayload = {
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
        user: {
            id: customer.id,
            role: 'customer',
            email: customer.email,
            firstName: profile?.firstName,
            lastName: profile?.lastName,
            avatarUrl: profile?.avatarUrl,
        },
    };

    await rotateCustomerSession(
        customer.id,
        hashedToken,
        newHashedToken,
        JSON.stringify(responsePayload)
    );

    setCustomerCookies(res, newAccessToken, newRefreshToken);
    return { ok: true, payload: responsePayload };
}

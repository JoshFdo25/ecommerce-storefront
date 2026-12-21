import type { Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { db } from '../db';
import { customers, customerProfiles } from '../db/schema';
import { eq } from 'drizzle-orm';
import { redisClient } from './redis';
import { migrateGuestCartToCustomer } from './cart';
import { encryptGracePayload, decryptGracePayload } from './crypto';
import {
    signCustomerAccessToken,
    rotateCustomerSession,
    revokeAllCustomerSessions,
    detectAndHandleCustomerRefreshReuse,
    isTokenIssuedBeforeRevocation,
    setCustomerCookies,
    clearCustomerCookies,
    acquireRefreshRotationLock,
    releaseRefreshRotationLock,
    waitForConcurrentRefreshRotation,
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
    | { ok: false; status: 401 | 503; error: string };

async function resolveCustomerGraceRotation(
    hashedToken: string,
    cachedRotation: string,
    res: Response,
    incomingGuestId?: string
): Promise<CustomerRefreshResult | null> {
    try {
        const decryptedJson = decryptGracePayload(cachedRotation, 'customer', hashedToken);
        if (!decryptedJson) {
            return null;
        }
        const rotationData = JSON.parse(decryptedJson) as CustomerRefreshPayload;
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
        return null;
    }
}

/**
 * Shared customer refresh token rotation flow used by both POST /api/v1/auth/refresh
 * and optionalCustomerAuth fallback so refresh tokens are ALWAYS rotated consistently,
 * serialized via a per-hash Redis claim lock to prevent concurrent double-rotation,
 * honor the 30s multi-tab concurrency grace window, and enforce token-family reuse detection.
 */
export async function executeCustomerRefreshRotation(
    rawRefreshToken: string,
    res: Response,
    incomingGuestId?: string
): Promise<CustomerRefreshResult> {
    const hashedToken = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    const rotatedKey = `customer_rotated:${hashedToken}`;
    const refreshKey = `customer_refresh:${hashedToken}`;
    const lockKey = `customer_refresh_lock:${hashedToken}`;

    // 1. Fast-path idempotent 30s multi-tab concurrency check (no lock needed when already rotated)
    const fastCachedRotation = await redisClient.get(rotatedKey);
    if (fastCachedRotation) {
        const resolved = await resolveCustomerGraceRotation(hashedToken, fastCachedRotation, res, incomingGuestId);
        if (resolved) return resolved;
    }

    // 2. Acquire per-hash claim lock to serialize simultaneous refresh attempts for the same token
    let lockToken = await acquireRefreshRotationLock(lockKey);

    if (!lockToken) {
        const waited = await waitForConcurrentRefreshRotation(rotatedKey, lockKey);
        if (waited.cachedRotation) {
            const resolved = await resolveCustomerGraceRotation(hashedToken, waited.cachedRotation, res, incomingGuestId);
            if (resolved) return resolved;
        }

        if (!waited.lockReleased) {
            // Lock holder is still busy beyond our wait budget; do NOT clear cookies or trigger false reuse detection
            return {
                ok: false,
                status: 503,
                error: 'Session refresh is already in progress. Please retry shortly.',
            };
        }

        // Lock was released without writing a grace cache. Only retry acquiring if the refresh token still exists
        // (e.g., previous holder hit a transient error before rotating); otherwise the previous holder already rejected it.
        const tokenStillPresent = await redisClient.exists(refreshKey);
        if (!tokenStillPresent) {
            const lateCachedRotation = await redisClient.get(rotatedKey);
            if (lateCachedRotation) {
                const resolved = await resolveCustomerGraceRotation(hashedToken, lateCachedRotation, res, incomingGuestId);
                if (resolved) return resolved;
            }
            clearCustomerCookies(res);
            return { ok: false, status: 401, error: 'Invalid or expired refresh token' };
        }

        lockToken = await acquireRefreshRotationLock(lockKey);
        if (!lockToken) {
            const retryWait = await waitForConcurrentRefreshRotation(rotatedKey, lockKey);
            if (retryWait.cachedRotation) {
                const resolved = await resolveCustomerGraceRotation(hashedToken, retryWait.cachedRotation, res, incomingGuestId);
                if (resolved) return resolved;
            }
            return {
                ok: false,
                status: 503,
                error: 'Session refresh is already in progress. Please retry shortly.',
            };
        }
    }

    try {
        // 3. Double-check grace cache inside lock in case another worker rotated just before we acquired the lock
        const lockedCachedRotation = await redisClient.get(rotatedKey);
        if (lockedCachedRotation) {
            const resolved = await resolveCustomerGraceRotation(hashedToken, lockedCachedRotation, res, incomingGuestId);
            if (resolved) return resolved;
        }

        // 4. Active refresh token lookup
        const customerId = await redisClient.get(refreshKey);
        if (!customerId) {
            // Detect replay of an already-rotated token past the 30s grace window & revoke token family
            await detectAndHandleCustomerRefreshReuse(hashedToken);
            clearCustomerCookies(res);
            return { ok: false, status: 401, error: 'Invalid or expired refresh token' };
        }

        // Single LEFT JOIN projection (R3 L3): fetches only auth + display fields (no passwordHash or shippingAddress JSONB)
        const [customerRow] = await db
            .select({
                id: customers.id,
                email: customers.email,
                isActive: customers.isActive,
                isDeleted: customers.isDeleted,
                firstName: customerProfiles.firstName,
                lastName: customerProfiles.lastName,
                avatarUrl: customerProfiles.avatarUrl,
            })
            .from(customers)
            .leftJoin(customerProfiles, eq(customerProfiles.customerId, customers.id))
            .where(eq(customers.id, customerId))
            .limit(1);

        if (!customerRow || customerRow.isDeleted || !customerRow.isActive) {
            await revokeAllCustomerSessions(customerId, true);
            clearCustomerCookies(res);
            return { ok: false, status: 401, error: 'Customer account not found or disabled' };
        }

        if (incomingGuestId) {
            await migrateGuestCartToCustomer(customerRow.id, incomingGuestId);
        }

        const newAccessToken = signCustomerAccessToken({
            id: customerRow.id,
            email: customerRow.email,
        });
        const newRefreshToken = crypto.randomBytes(40).toString('hex');
        const newHashedToken = crypto.createHash('sha256').update(newRefreshToken).digest('hex');

        const responsePayload: CustomerRefreshPayload = {
            accessToken: newAccessToken,
            refreshToken: newRefreshToken,
            user: {
                id: customerRow.id,
                role: 'customer',
                email: customerRow.email,
                firstName: customerRow.firstName,
                lastName: customerRow.lastName,
                avatarUrl: customerRow.avatarUrl,
            },
        };

        const encryptedGracePayload = encryptGracePayload(
            JSON.stringify(responsePayload),
            'customer',
            hashedToken
        );

        await rotateCustomerSession(
            customerRow.id,
            hashedToken,
            newHashedToken,
            encryptedGracePayload
        );

        setCustomerCookies(res, newAccessToken, newRefreshToken);
        return { ok: true, payload: responsePayload };
    } finally {
        await releaseRefreshRotationLock(lockKey, lockToken);
    }
}

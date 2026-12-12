import type { Request, Response } from 'express';
import crypto from 'crypto';
import { redisClient } from './redis';
import {
    ACCESS_TOKEN_MAX_TTL,
    signCustomerAccessToken,
    signStaffAccessToken,
    verifyCustomerAccessToken,
    verifyStaffAccessToken,
} from './jwt';

export {
    ACCESS_TOKEN_MAX_TTL,
    signCustomerAccessToken,
    signStaffAccessToken,
    verifyCustomerAccessToken,
    verifyStaffAccessToken,
};

export const CUSTOMER_REFRESH_TTL = 14 * 24 * 60 * 60; // 14 days
export const STAFF_REFRESH_TTL = 7 * 24 * 60 * 60; // 7 days
export const ACTIVE_CACHE_TTL = 300; // 5 minutes
export const ROTATION_GRACE_TTL = 30; // 30 seconds

/**
 * Only non-browser / mobile / API clients that explicitly request body token transport
 * via `X-Token-Transport: body` receive raw tokens in JSON responses.
 * Browser clients rely strictly on HttpOnly, SameSite=Lax cookies so XSS cannot scrape tokens.
 */
export function shouldIncludeTokensInBody(req: Request): boolean {
    return req.get('x-token-transport')?.trim().toLowerCase() === 'body';
}

function buildCookieOptions() {
    const cookieOptions: any = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
    };
    if (process.env.NODE_ENV === 'production' && process.env.COOKIE_DOMAIN) {
        cookieOptions.domain = process.env.COOKIE_DOMAIN;
    }
    return cookieOptions;
}

export function setCustomerCookies(res: Response, accessToken: string, refreshToken: string): void {
    const cookieOptions = buildCookieOptions();
    res.cookie('storefront_customer_token', accessToken, { ...cookieOptions, maxAge: ACCESS_TOKEN_MAX_TTL * 1000 });
    res.cookie('customer_refresh_token', refreshToken, { ...cookieOptions, maxAge: CUSTOMER_REFRESH_TTL * 1000 });
}

export function clearCustomerCookies(res: Response): void {
    const cookieOptions = buildCookieOptions();
    res.clearCookie('storefront_customer_token', cookieOptions);
    res.clearCookie('customer_refresh_token', cookieOptions);
    // Sweep any legacy cookie names from pre-separation browser sessions
    res.clearCookie('storefront_access_token', cookieOptions);
    res.clearCookie('storefront_refresh_token', cookieOptions);
}

export function setStaffCookies(res: Response, accessToken: string, refreshToken: string): void {
    const cookieOptions = buildCookieOptions();
    res.cookie('storefront_staff_token', accessToken, { ...cookieOptions, maxAge: ACCESS_TOKEN_MAX_TTL * 1000 });
    res.cookie('staff_refresh_token', refreshToken, { ...cookieOptions, maxAge: STAFF_REFRESH_TTL * 1000 });
}

export function clearStaffCookies(res: Response): void {
    const cookieOptions = buildCookieOptions();
    res.clearCookie('storefront_staff_token', cookieOptions);
    res.clearCookie('staff_refresh_token', cookieOptions);
}

/**
 * Checks whether a decoded JWT was issued before a user-wide revocation timestamp.
 */
export function isTokenIssuedBeforeRevocation(
    decoded: { iat?: number; iatMs?: number },
    revokedBeforeRaw: string | null
): boolean {
    if (!revokedBeforeRaw) return false;
    const revokedBeforeMs = Number(revokedBeforeRaw);
    if (!Number.isFinite(revokedBeforeMs)) return false;

    if (typeof decoded.iatMs === 'number') {
        return decoded.iatMs < revokedBeforeMs;
    }
    if (typeof decoded.iat === 'number') {
        return decoded.iat * 1000 <= revokedBeforeMs;
    }
    return false;
}

interface RefreshTokenMeta {
    userId: string;
    familyId: string;
    prevHash: string | null;
}

interface UsedRefreshRecord {
    userId: string;
    familyId: string;
    nextHash: string;
}

function safeParseJson<T>(raw: string | null): T | null {
    if (!raw) return null;
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
}

// ============================================================================
// CUSTOMER SESSION MANAGEMENT, GRACE PURGE & REUSE DETECTION
// ============================================================================

export async function registerCustomerSession(
    customerId: string,
    hashedRefreshToken: string
): Promise<void> {
    const familyId = crypto.randomUUID();
    const meta: RefreshTokenMeta = {
        userId: customerId,
        familyId,
        prevHash: null,
    };

    const pipeline = redisClient.pipeline();
    pipeline.set(`customer_refresh:${hashedRefreshToken}`, customerId, 'EX', CUSTOMER_REFRESH_TTL);
    pipeline.set(`customer_refresh_meta:${hashedRefreshToken}`, JSON.stringify(meta), 'EX', CUSTOMER_REFRESH_TTL);
    pipeline.sadd(`customer_family:${familyId}`, hashedRefreshToken);
    pipeline.expire(`customer_family:${familyId}`, CUSTOMER_REFRESH_TTL);
    pipeline.sadd(`customer_sessions:${customerId}`, hashedRefreshToken);
    pipeline.expire(`customer_sessions:${customerId}`, CUSTOMER_REFRESH_TTL);
    pipeline.set(`customer_active:${customerId}`, '1', 'EX', ACTIVE_CACHE_TTL);
    await pipeline.exec();
}

export async function rotateCustomerSession(
    customerId: string,
    oldHashedToken: string,
    newHashedToken: string,
    responsePayloadJson: string
): Promise<void> {
    const oldMeta = safeParseJson<RefreshTokenMeta>(
        await redisClient.get(`customer_refresh_meta:${oldHashedToken}`)
    );
    const familyId = oldMeta?.familyId || crypto.randomUUID();

    const newMeta: RefreshTokenMeta = {
        userId: customerId,
        familyId,
        prevHash: oldHashedToken,
    };
    const usedRecord: UsedRefreshRecord = {
        userId: customerId,
        familyId,
        nextHash: newHashedToken,
    };

    const pipeline = redisClient.pipeline();
    pipeline.del(`customer_refresh:${oldHashedToken}`);
    pipeline.del(`customer_refresh_meta:${oldHashedToken}`);
    pipeline.srem(`customer_sessions:${customerId}`, oldHashedToken);
    pipeline.srem(`customer_family:${familyId}`, oldHashedToken);
    pipeline.set(`customer_rotated:${oldHashedToken}`, responsePayloadJson, 'EX', ROTATION_GRACE_TTL);
    pipeline.set(`customer_used_refresh:${oldHashedToken}`, JSON.stringify(usedRecord), 'EX', CUSTOMER_REFRESH_TTL);
    pipeline.set(`customer_refresh:${newHashedToken}`, customerId, 'EX', CUSTOMER_REFRESH_TTL);
    pipeline.set(`customer_refresh_meta:${newHashedToken}`, JSON.stringify(newMeta), 'EX', CUSTOMER_REFRESH_TTL);
    pipeline.sadd(`customer_family:${familyId}`, newHashedToken);
    pipeline.expire(`customer_family:${familyId}`, CUSTOMER_REFRESH_TTL);
    pipeline.sadd(`customer_sessions:${customerId}`, newHashedToken);
    pipeline.expire(`customer_sessions:${customerId}`, CUSTOMER_REFRESH_TTL);
    pipeline.set(`customer_active:${customerId}`, '1', 'EX', ACTIVE_CACHE_TTL);
    await pipeline.exec();
}

export async function revokeCustomerRefreshToken(hashedRefreshToken: string): Promise<void> {
    const [customerIdFromKey, metaRaw, graceRaw, usedRaw] = await redisClient.mget(
        `customer_refresh:${hashedRefreshToken}`,
        `customer_refresh_meta:${hashedRefreshToken}`,
        `customer_rotated:${hashedRefreshToken}`,
        `customer_used_refresh:${hashedRefreshToken}`
    );
    const meta = safeParseJson<RefreshTokenMeta>(metaRaw);
    const used = safeParseJson<UsedRefreshRecord>(usedRaw);
    const customerId = customerIdFromKey || meta?.userId || (graceRaw ? used?.userId : null) || null;

    const pipeline = redisClient.pipeline();
    pipeline.del(`customer_refresh:${hashedRefreshToken}`);
    pipeline.del(`customer_refresh_meta:${hashedRefreshToken}`);
    pipeline.del(`customer_rotated:${hashedRefreshToken}`);
    if (meta?.prevHash) {
        // Purge the 30-second rotation grace cache for the predecessor token immediately
        pipeline.del(`customer_rotated:${meta.prevHash}`);
    }
    if (graceRaw && used?.nextHash) {
        // If logout raced a recent rotation (within 30s grace window), also revoke the successor token
        pipeline.del(`customer_refresh:${used.nextHash}`);
        pipeline.del(`customer_refresh_meta:${used.nextHash}`);
        pipeline.del(`customer_rotated:${used.nextHash}`);
        pipeline.srem(`customer_sessions:${used.userId}`, used.nextHash);
        pipeline.srem(`customer_family:${used.familyId}`, used.nextHash);
    }
    if (customerId) {
        pipeline.srem(`customer_sessions:${customerId}`, hashedRefreshToken);
    }
    if (meta?.familyId) {
        pipeline.srem(`customer_family:${meta.familyId}`, hashedRefreshToken);
    }
    await pipeline.exec();
}

export async function revokeCustomerTokenFamily(
    customerId: string,
    familyId: string
): Promise<void> {
    const familyHashes = await redisClient.smembers(`customer_family:${familyId}`);
    const metaRaws =
        familyHashes.length > 0
            ? await redisClient.mget(...familyHashes.map((h) => `customer_refresh_meta:${h}`))
            : [];

    const pipeline = redisClient.pipeline();
    familyHashes.forEach((hash, idx) => {
        pipeline.del(`customer_refresh:${hash}`);
        pipeline.del(`customer_refresh_meta:${hash}`);
        pipeline.del(`customer_rotated:${hash}`);
        pipeline.srem(`customer_sessions:${customerId}`, hash);
        const meta = safeParseJson<RefreshTokenMeta>(metaRaws[idx] ?? null);
        if (meta?.prevHash) {
            pipeline.del(`customer_rotated:${meta.prevHash}`);
        }
    });
    pipeline.del(`customer_family:${familyId}`);

    // If this token family still had live descendants, immediately invalidate active access JWTs too
    if (familyHashes.length > 0) {
        pipeline.set(`customer_revoked_before:${customerId}`, String(Date.now()), 'EX', ACCESS_TOKEN_MAX_TTL);
    }

    await pipeline.exec();
}

export async function detectAndHandleCustomerRefreshReuse(
    hashedRefreshToken: string
): Promise<boolean> {
    const used = safeParseJson<UsedRefreshRecord>(
        await redisClient.get(`customer_used_refresh:${hashedRefreshToken}`)
    );
    if (!used) return false;

    console.warn(
        `[SECURITY] Customer refresh token reuse detected (customerId=${used.userId}, familyId=${used.familyId}). Revoking token family.`
    );
    await revokeCustomerTokenFamily(used.userId, used.familyId);
    return true;
}

export async function revokeAllCustomerSessions(
    customerId: string,
    markInactive = false
): Promise<void> {
    const sessionHashes = await redisClient.smembers(`customer_sessions:${customerId}`);
    const metaRaws =
        sessionHashes.length > 0
            ? await redisClient.mget(...sessionHashes.map((h) => `customer_refresh_meta:${h}`))
            : [];

    const pipeline = redisClient.pipeline();

    sessionHashes.forEach((hash, idx) => {
        pipeline.del(`customer_refresh:${hash}`);
        pipeline.del(`customer_refresh_meta:${hash}`);
        pipeline.del(`customer_rotated:${hash}`);
        const meta = safeParseJson<RefreshTokenMeta>(metaRaws[idx] ?? null);
        if (meta?.prevHash) {
            pipeline.del(`customer_rotated:${meta.prevHash}`);
        }
        if (meta?.familyId) {
            pipeline.del(`customer_family:${meta.familyId}`);
        }
    });

    pipeline.del(`customer_sessions:${customerId}`);
    pipeline.set(`customer_revoked_before:${customerId}`, String(Date.now()), 'EX', ACCESS_TOKEN_MAX_TTL);

    if (markInactive) {
        pipeline.set(`customer_active:${customerId}`, '0', 'EX', ACCESS_TOKEN_MAX_TTL);
    }

    await pipeline.exec();
}

export async function blacklistCustomerAccessToken(token: string | undefined): Promise<void> {
    if (!token) return;
    try {
        const decoded = verifyCustomerAccessToken(token);
        if (decoded?.type === 'customer' && decoded?.jti && typeof decoded?.exp === 'number') {
            const remainingSeconds = decoded.exp - Math.floor(Date.now() / 1000);
            if (remainingSeconds > 0) {
                await redisClient.set(`customer_jwt_revoked:${decoded.jti}`, '1', 'EX', remainingSeconds);
            }
        }
    } catch {
        // Token already expired or invalid; no need to blacklist
    }
}

// ============================================================================
// STAFF SESSION MANAGEMENT, GRACE PURGE & REUSE DETECTION
// ============================================================================

export async function registerStaffSession(
    staffId: string,
    hashedRefreshToken: string,
    role: string,
    permissions: string[]
): Promise<void> {
    const familyId = crypto.randomUUID();
    const meta: RefreshTokenMeta = {
        userId: staffId,
        familyId,
        prevHash: null,
    };

    const pipeline = redisClient.pipeline();
    pipeline.set(`staff_refresh:${hashedRefreshToken}`, staffId, 'EX', STAFF_REFRESH_TTL);
    pipeline.set(`staff_refresh_meta:${hashedRefreshToken}`, JSON.stringify(meta), 'EX', STAFF_REFRESH_TTL);
    pipeline.sadd(`staff_family:${familyId}`, hashedRefreshToken);
    pipeline.expire(`staff_family:${familyId}`, STAFF_REFRESH_TTL);
    pipeline.sadd(`staff_sessions:${staffId}`, hashedRefreshToken);
    pipeline.expire(`staff_sessions:${staffId}`, STAFF_REFRESH_TTL);
    pipeline.set(`staff_active:${staffId}`, '1', 'EX', ACTIVE_CACHE_TTL);
    pipeline.set(`staff_role:${staffId}`, role, 'EX', ACTIVE_CACHE_TTL);
    pipeline.set(`staff_permissions:${staffId}`, JSON.stringify(permissions || []), 'EX', ACTIVE_CACHE_TTL);
    await pipeline.exec();
}

export async function rotateStaffSession(
    staffId: string,
    oldHashedToken: string,
    newHashedToken: string,
    role: string,
    permissions: string[],
    responsePayloadJson: string
): Promise<void> {
    const oldMeta = safeParseJson<RefreshTokenMeta>(
        await redisClient.get(`staff_refresh_meta:${oldHashedToken}`)
    );
    const familyId = oldMeta?.familyId || crypto.randomUUID();

    const newMeta: RefreshTokenMeta = {
        userId: staffId,
        familyId,
        prevHash: oldHashedToken,
    };
    const usedRecord: UsedRefreshRecord = {
        userId: staffId,
        familyId,
        nextHash: newHashedToken,
    };

    const pipeline = redisClient.pipeline();
    pipeline.del(`staff_refresh:${oldHashedToken}`);
    pipeline.del(`staff_refresh_meta:${oldHashedToken}`);
    pipeline.srem(`staff_sessions:${staffId}`, oldHashedToken);
    pipeline.srem(`staff_family:${familyId}`, oldHashedToken);
    pipeline.set(`staff_rotated:${oldHashedToken}`, responsePayloadJson, 'EX', ROTATION_GRACE_TTL);
    pipeline.set(`staff_used_refresh:${oldHashedToken}`, JSON.stringify(usedRecord), 'EX', STAFF_REFRESH_TTL);
    pipeline.set(`staff_refresh:${newHashedToken}`, staffId, 'EX', STAFF_REFRESH_TTL);
    pipeline.set(`staff_refresh_meta:${newHashedToken}`, JSON.stringify(newMeta), 'EX', STAFF_REFRESH_TTL);
    pipeline.sadd(`staff_family:${familyId}`, newHashedToken);
    pipeline.expire(`staff_family:${familyId}`, STAFF_REFRESH_TTL);
    pipeline.sadd(`staff_sessions:${staffId}`, newHashedToken);
    pipeline.expire(`staff_sessions:${staffId}`, STAFF_REFRESH_TTL);
    pipeline.set(`staff_active:${staffId}`, '1', 'EX', ACTIVE_CACHE_TTL);
    pipeline.set(`staff_role:${staffId}`, role, 'EX', ACTIVE_CACHE_TTL);
    pipeline.set(`staff_permissions:${staffId}`, JSON.stringify(permissions || []), 'EX', ACTIVE_CACHE_TTL);
    await pipeline.exec();
}

export async function revokeStaffRefreshToken(hashedRefreshToken: string): Promise<void> {
    const [staffIdFromKey, metaRaw, graceRaw, usedRaw] = await redisClient.mget(
        `staff_refresh:${hashedRefreshToken}`,
        `staff_refresh_meta:${hashedRefreshToken}`,
        `staff_rotated:${hashedRefreshToken}`,
        `staff_used_refresh:${hashedRefreshToken}`
    );
    const meta = safeParseJson<RefreshTokenMeta>(metaRaw);
    const used = safeParseJson<UsedRefreshRecord>(usedRaw);
    const staffId = staffIdFromKey || meta?.userId || (graceRaw ? used?.userId : null) || null;

    const pipeline = redisClient.pipeline();
    pipeline.del(`staff_refresh:${hashedRefreshToken}`);
    pipeline.del(`staff_refresh_meta:${hashedRefreshToken}`);
    pipeline.del(`staff_rotated:${hashedRefreshToken}`);
    if (meta?.prevHash) {
        // Purge the 30-second rotation grace cache for the predecessor token immediately
        pipeline.del(`staff_rotated:${meta.prevHash}`);
    }
    if (graceRaw && used?.nextHash) {
        // If logout raced a recent rotation (within 30s grace window), also revoke the successor token
        pipeline.del(`staff_refresh:${used.nextHash}`);
        pipeline.del(`staff_refresh_meta:${used.nextHash}`);
        pipeline.del(`staff_rotated:${used.nextHash}`);
        pipeline.srem(`staff_sessions:${used.userId}`, used.nextHash);
        pipeline.srem(`staff_family:${used.familyId}`, used.nextHash);
    }
    if (staffId) {
        pipeline.srem(`staff_sessions:${staffId}`, hashedRefreshToken);
    }
    if (meta?.familyId) {
        pipeline.srem(`staff_family:${meta.familyId}`, hashedRefreshToken);
    }
    await pipeline.exec();
}

export async function revokeStaffTokenFamily(
    staffId: string,
    familyId: string
): Promise<void> {
    const familyHashes = await redisClient.smembers(`staff_family:${familyId}`);
    const metaRaws =
        familyHashes.length > 0
            ? await redisClient.mget(...familyHashes.map((h) => `staff_refresh_meta:${h}`))
            : [];

    const pipeline = redisClient.pipeline();
    familyHashes.forEach((hash, idx) => {
        pipeline.del(`staff_refresh:${hash}`);
        pipeline.del(`staff_refresh_meta:${hash}`);
        pipeline.del(`staff_rotated:${hash}`);
        pipeline.srem(`staff_sessions:${staffId}`, hash);
        const meta = safeParseJson<RefreshTokenMeta>(metaRaws[idx] ?? null);
        if (meta?.prevHash) {
            pipeline.del(`staff_rotated:${meta.prevHash}`);
        }
    });
    pipeline.del(`staff_family:${familyId}`);

    // If this token family still had live descendants, immediately invalidate active access JWTs too
    if (familyHashes.length > 0) {
        pipeline.set(`staff_revoked_before:${staffId}`, String(Date.now()), 'EX', ACCESS_TOKEN_MAX_TTL);
    }

    await pipeline.exec();
}

export async function detectAndHandleStaffRefreshReuse(
    hashedRefreshToken: string
): Promise<{ userId: string; familyId: string } | null> {
    const used = safeParseJson<UsedRefreshRecord>(
        await redisClient.get(`staff_used_refresh:${hashedRefreshToken}`)
    );
    if (!used) return null;

    console.warn(
        `[SECURITY] Staff refresh token reuse detected (staffId=${used.userId}, familyId=${used.familyId}). Revoking token family.`
    );
    await revokeStaffTokenFamily(used.userId, used.familyId);
    return { userId: used.userId, familyId: used.familyId };
}

export async function revokeAllStaffSessions(
    staffId: string,
    markInactive = false
): Promise<void> {
    const sessionHashes = await redisClient.smembers(`staff_sessions:${staffId}`);
    const metaRaws =
        sessionHashes.length > 0
            ? await redisClient.mget(...sessionHashes.map((h) => `staff_refresh_meta:${h}`))
            : [];

    const pipeline = redisClient.pipeline();

    sessionHashes.forEach((hash, idx) => {
        pipeline.del(`staff_refresh:${hash}`);
        pipeline.del(`staff_refresh_meta:${hash}`);
        pipeline.del(`staff_rotated:${hash}`);
        const meta = safeParseJson<RefreshTokenMeta>(metaRaws[idx] ?? null);
        if (meta?.prevHash) {
            pipeline.del(`staff_rotated:${meta.prevHash}`);
        }
        if (meta?.familyId) {
            pipeline.del(`staff_family:${meta.familyId}`);
        }
    });

    pipeline.del(`staff_sessions:${staffId}`);
    pipeline.set(`staff_revoked_before:${staffId}`, String(Date.now()), 'EX', ACCESS_TOKEN_MAX_TTL);

    if (markInactive) {
        pipeline.set(`staff_active:${staffId}`, '0', 'EX', ACCESS_TOKEN_MAX_TTL);
    }

    await pipeline.exec();
}

export async function blacklistStaffAccessToken(token: string | undefined): Promise<void> {
    if (!token) return;
    try {
        const decoded = verifyStaffAccessToken(token);
        if (decoded?.type === 'staff' && decoded?.jti && typeof decoded?.exp === 'number') {
            const remainingSeconds = decoded.exp - Math.floor(Date.now() / 1000);
            if (remainingSeconds > 0) {
                await redisClient.set(`staff_jwt_revoked:${decoded.jti}`, '1', 'EX', remainingSeconds);
            }
        }
    } catch {
        // Token already expired or invalid; no need to blacklist
    }
}

export function setStaffAccessCookie(
    res: Response,
    accessToken: string,
    maxAgeMs: number = ACCESS_TOKEN_MAX_TTL * 1000
): void {
    const cookieOptions = buildCookieOptions();
    res.cookie('storefront_staff_token', accessToken, {
        ...cookieOptions,
        maxAge: Math.max(1000, Math.floor(maxAgeMs)),
    });
}

export function haveStaffClaimsDrifted(
    jwtRole: unknown,
    jwtPermissions: unknown,
    currentRole: string,
    currentPermissions: string[]
): boolean {
    if (jwtRole !== currentRole) return true;
    const tokenPerms = Array.isArray(jwtPermissions) ? jwtPermissions : [];
    if (tokenPerms.length !== currentPermissions.length) return true;
    const sortedToken = [...tokenPerms].sort();
    const sortedCurrent = [...currentPermissions].sort();
    for (let i = 0; i < sortedToken.length; i++) {
        if (sortedToken[i] !== sortedCurrent[i]) return true;
    }
    return false;
}

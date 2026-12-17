import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import { redisClient } from '../lib/redis';
import { db } from '../db';
import { customers } from '../db/schema';
import { eq } from 'drizzle-orm';
import {
    isTokenIssuedBeforeRevocation,
    ACTIVE_CACHE_TTL,
    verifyCustomerAccessToken,
    verifyStaffAccessToken,
    clearCustomerCookies,
} from '../lib/sessions';
import { executeCustomerRefreshRotation } from '../lib/customerRefresh';

declare global {
    namespace Express {
        interface Request {
            customer?: {
                id: string;
                type: 'customer';
                email?: string;
            };
        }
    }
}

/**
 * Rejects requests carrying an active Staff Portal session on consumer-only
 * mutating routes (`/api/v1/checkout`, mutating `/api/v1/cart/*`) (H5).
 * Verifies the staff JWT / refresh session so stale or corrupt cookies never
 * falsely block real guests.
 */
export const rejectStaffSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const staffToken = req.cookies?.storefront_staff_token;
        if (staffToken) {
            try {
                const decoded = verifyStaffAccessToken(staffToken);
                if (decoded.type === 'staff') {
                    const staffId = decoded.id || decoded.sub;
                    const keys = [
                        `staff_revoked_before:${staffId}`,
                        ...(decoded.jti ? [`staff_jwt_revoked:${decoded.jti}`] : []),
                    ];
                    const [revokedBefore, jtiRevoked] = await redisClient.mget(...keys);
                    const isRevoked =
                        jtiRevoked === '1' || isTokenIssuedBeforeRevocation(decoded, revokedBefore ?? null);

                    if (!isRevoked) {
                        return res.status(403).json({
                            error: 'Staff accounts cannot hold consumer carts or place orders. Please sign out of the staff portal first.',
                        });
                    }
                }
            } catch {
                // Expired or invalid staff access token; fall through to check active staff refresh session
            }
        }

        const staffRefresh = req.cookies?.staff_refresh_token;
        const hasAnyCustomerCookie = Boolean(
            req.cookies?.storefront_customer_token || req.cookies?.customer_refresh_token
        );
        if (staffRefresh && !hasAnyCustomerCookie) {
            const hashedStaffRefresh = crypto.createHash('sha256').update(staffRefresh).digest('hex');
            const exists = await redisClient.exists(`staff_refresh:${hashedStaffRefresh}`);
            if (exists === 1) {
                return res.status(403).json({
                    error: 'Staff accounts cannot hold consumer carts or place orders. Please sign out of the staff portal first.',
                });
            }
        }
    } catch (err) {
        console.error('[Auth] Staff session check error on consumer route:', err);
        return res.status(503).json({
            error: 'Authentication service temporarily unavailable. Please try again shortly.',
        });
    }

    return next();
};

export const requireCustomerAuth = () => {
    return async (req: Request, res: Response, next: NextFunction) => {
        const token =
            req.headers.authorization?.split(' ')[1] ||
            req.cookies?.storefront_customer_token;

        if (!token) {
            return res.status(401).json({ error: 'Customer authentication required' });
        }

        // Narrow JWT verification try/catch so only token signature/expiry errors return 401
        let decoded: any;
        try {
            decoded = verifyCustomerAccessToken(token);
        } catch {
            return res.status(401).json({ error: 'Invalid or expired customer token' });
        }

        // Strict token type check (rejects tokens with missing or non-customer type)
        if (decoded.type !== 'customer') {
            return res.status(403).json({ error: 'Invalid token type for customer resource' });
        }

        const customerId = decoded.id || decoded.sub;

        // Infrastructure lookups (Redis/DB) return 503 on outage rather than masking as 401
        try {
            const keys = [
                `customer_active:${customerId}`,
                `customer_revoked_before:${customerId}`,
                ...(decoded.jti ? [`customer_jwt_revoked:${decoded.jti}`] : []),
            ];
            const [cachedActive, revokedBefore, jtiRevoked] = await redisClient.mget(...keys);

            if (jtiRevoked === '1' || isTokenIssuedBeforeRevocation(decoded, revokedBefore ?? null)) {
                return res.status(401).json({ error: 'Customer session has been revoked' });
            }

            if (cachedActive !== null) {
                if (cachedActive === '0') {
                    return res.status(401).json({ error: 'Customer account not found or disabled' });
                }
            } else {
                const [customer] = await db
                    .select({ isActive: customers.isActive, isDeleted: customers.isDeleted })
                    .from(customers)
                    .where(eq(customers.id, customerId))
                    .limit(1);

                if (!customer || !customer.isActive || customer.isDeleted) {
                    await redisClient.set(`customer_active:${customerId}`, '0', 'EX', ACTIVE_CACHE_TTL);
                    return res.status(401).json({ error: 'Customer account not found or disabled' });
                }

                await redisClient.set(`customer_active:${customerId}`, '1', 'EX', ACTIVE_CACHE_TTL);
            }

            req.customer = {
                id: customerId,
                type: 'customer',
                email: decoded.email
            };
            next();
        } catch (err) {
            console.error('Customer Auth Infrastructure Error:', err);
            return res.status(503).json({ error: 'Authentication service temporarily unavailable. Please try again shortly.' });
        }
    };
};

/**
 * Shared customer authentication resolver supporting optional guest fallback OR
 * strict non-downgrade mode (`rejectExpiredCustomerSession: true`) for checkout (H6).
 */
async function resolveOptionalCustomerAuth(
    req: Request,
    res: Response,
    next: NextFunction,
    rejectExpiredCustomerSession: boolean
) {
    const token =
        req.headers.authorization?.split(' ')[1] ||
        req.cookies?.storefront_customer_token;
    const refreshToken = req.cookies?.customer_refresh_token;
    const checkoutModeHeader = req.get('x-checkout-mode')?.trim().toLowerCase();
    const clientExpectsCustomerAuth =
        Boolean(token) || Boolean(refreshToken) || checkoutModeHeader === 'authenticated';

    try {
        if (token) {
            let decoded: any = null;
            try {
                decoded = verifyCustomerAccessToken(token);
            } catch {
                // Access token expired or invalid; fall through to refresh token rotation
            }

            if (decoded && decoded.type === 'customer') {
                const customerId = decoded.id || decoded.sub;
                const keys = [
                    `customer_active:${customerId}`,
                    `customer_revoked_before:${customerId}`,
                    ...(decoded.jti ? [`customer_jwt_revoked:${decoded.jti}`] : []),
                ];
                const [cachedActive, revokedBefore, jtiRevoked] = await redisClient.mget(...keys);

                const isRevoked =
                    jtiRevoked === '1' || isTokenIssuedBeforeRevocation(decoded, revokedBefore ?? null);

                if (isRevoked || cachedActive === '0') {
                    if (rejectExpiredCustomerSession) {
                        clearCustomerCookies(res);
                        return res.status(401).json({
                            error: 'Your session has expired or been revoked. Please sign in again to complete checkout.',
                        });
                    }
                    return next();
                }

                if (cachedActive === null) {
                    const [customer] = await db
                        .select({ isActive: customers.isActive, isDeleted: customers.isDeleted })
                        .from(customers)
                        .where(eq(customers.id, customerId))
                        .limit(1);
                    if (!customer || !customer.isActive || customer.isDeleted) {
                        await redisClient.set(`customer_active:${customerId}`, '0', 'EX', ACTIVE_CACHE_TTL);
                        if (rejectExpiredCustomerSession) {
                            clearCustomerCookies(res);
                            return res.status(401).json({
                                error: 'Customer account not found or disabled. Please sign in again.',
                            });
                        }
                        return next();
                    }
                    await redisClient.set(`customer_active:${customerId}`, '1', 'EX', ACTIVE_CACHE_TTL);
                }

                req.customer = {
                    id: customerId,
                    type: 'customer',
                    email: decoded.email
                };
                return next();
            }
        }

        // Seamless fallback: Rotate refresh token cleanly (with 30s grace window & reuse detection)
        if (refreshToken) {
            const result = await executeCustomerRefreshRotation(refreshToken, res);
            if (result.ok) {
                req.customer = {
                    id: result.payload.user.id,
                    type: 'customer',
                    email: result.payload.user.email,
                };
                return next();
            }

            if (rejectExpiredCustomerSession) {
                if (result.status >= 500) {
                    return res.status(503).json({
                        error: 'Authentication service temporarily unavailable. Please try again shortly.',
                    });
                }
                clearCustomerCookies(res);
                return res.status(401).json({
                    error: 'Your session has expired. Please sign in again to complete checkout.',
                });
            }
        }

        // If client explicitly indicated authenticated checkout or sent an invalid token with no refresh token,
        // return 401 instead of silently downgrading to guest checkout (H6).
        if (rejectExpiredCustomerSession && clientExpectsCustomerAuth) {
            clearCustomerCookies(res);
            return res.status(401).json({
                error: 'Your session has expired. Please sign in again to complete checkout.',
            });
        }
    } catch (err) {
        if (rejectExpiredCustomerSession && clientExpectsCustomerAuth) {
            console.error('[Checkout Auth] Customer session infrastructure error:', err);
            return res.status(503).json({
                error: 'Authentication service temporarily unavailable. Please try again shortly.',
            });
        }
        // Safe fallback for non-checkout optional routes: proceed as guest
    }

    return next();
}

export const optionalCustomerAuth = async (req: Request, res: Response, next: NextFunction) => {
    return resolveOptionalCustomerAuth(req, res, next, false);
};

export const checkoutCustomerAuth = async (req: Request, res: Response, next: NextFunction) => {
    return resolveOptionalCustomerAuth(req, res, next, true);
};

import { Request, Response, NextFunction } from 'express';
import { redisClient } from '../lib/redis';
import { db } from '../db';
import { customers } from '../db/schema';
import { eq } from 'drizzle-orm';
import {
    isTokenIssuedBeforeRevocation,
    ACTIVE_CACHE_TTL,
    verifyCustomerAccessToken,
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

            if (jtiRevoked === '1' || isTokenIssuedBeforeRevocation(decoded, revokedBefore)) {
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
            req.user = {
                id: req.customer.id,
                role: 'customer'
            };
            next();
        } catch (err) {
            console.error('Customer Auth Infrastructure Error:', err);
            return res.status(503).json({ error: 'Authentication service temporarily unavailable. Please try again shortly.' });
        }
    };
};

export const optionalCustomerAuth = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const token =
            req.headers.authorization?.split(' ')[1] ||
            req.cookies?.storefront_customer_token;

        if (token) {
            try {
                const decoded = verifyCustomerAccessToken(token);
                if (decoded.type === 'customer') {
                    const customerId = decoded.id || decoded.sub;
                    const keys = [
                        `customer_active:${customerId}`,
                        `customer_revoked_before:${customerId}`,
                        ...(decoded.jti ? [`customer_jwt_revoked:${decoded.jti}`] : []),
                    ];
                    const [cachedActive, revokedBefore, jtiRevoked] = await redisClient.mget(...keys);

                    const isRevoked =
                        jtiRevoked === '1' || isTokenIssuedBeforeRevocation(decoded, revokedBefore);

                    if (isRevoked || cachedActive === '0') {
                        return next(); // Revoked or disabled customer — do not trust token or fall back to refresh
                    }

                    if (cachedActive === null) {
                        const [customer] = await db
                            .select({ isActive: customers.isActive, isDeleted: customers.isDeleted })
                            .from(customers)
                            .where(eq(customers.id, customerId))
                            .limit(1);
                        if (!customer || !customer.isActive || customer.isDeleted) {
                            await redisClient.set(`customer_active:${customerId}`, '0', 'EX', ACTIVE_CACHE_TTL);
                            return next();
                        }
                        await redisClient.set(`customer_active:${customerId}`, '1', 'EX', ACTIVE_CACHE_TTL);
                    }

                    req.customer = {
                        id: customerId,
                        type: 'customer',
                        email: decoded.email
                    };
                    req.user = {
                        id: req.customer.id,
                        role: 'customer'
                    };
                    return next();
                }
            } catch {
                // Access token expired or invalid; fall through to refresh token rotation
            }
        }

        // Seamless fallback: Rotate refresh token cleanly (with 30s grace window & reuse detection)
        const refreshToken = req.cookies?.customer_refresh_token;

        if (refreshToken) {
            const result = await executeCustomerRefreshRotation(refreshToken, res);
            if (result.ok) {
                req.customer = {
                    id: result.payload.user.id,
                    type: 'customer',
                    email: result.payload.user.email,
                };
                req.user = {
                    id: result.payload.user.id,
                    role: 'customer',
                };
                return next();
            }
        }
    } catch {
        // Safe fallback: proceed as guest
    }
    next();
};

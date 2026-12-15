import { Request, Response, NextFunction } from 'express';
import { redisClient } from '../lib/redis';
import { db } from '../db';
import { staffUsers } from '../db/schema';
import { eq } from 'drizzle-orm';
import { StaffPermission } from '../schemas';
import {
    isTokenIssuedBeforeRevocation,
    signStaffAccessToken,
    verifyStaffAccessToken,
    setStaffAccessCookie,
    haveStaffClaimsDrifted,
    ACCESS_TOKEN_MAX_TTL,
    ACTIVE_CACHE_TTL,
} from '../lib/sessions';

declare global {
    namespace Express {
        interface Request {
            staff?: {
                id: string;
                type: 'staff';
                role: 'manager' | 'admin';
                permissions: string[];
                email?: string;
                jwtExp?: number;
            };
        }
    }
}

export const requireStaffAuth = (allowedRoles: ('manager' | 'admin')[] = []) => {
    return async (req: Request, res: Response, next: NextFunction) => {
        const token =
            req.headers.authorization?.split(' ')[1] ||
            req.cookies?.storefront_staff_token;

        if (!token) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        // Narrow JWT verification try/catch so ONLY cryptographic/expiry token failures return 401
        let decoded: any;
        try {
            decoded = verifyStaffAccessToken(token);
        } catch {
            return res.status(401).json({ error: 'Invalid or expired staff token' });
        }

        if (decoded.type !== 'staff') {
            return res.status(403).json({ error: 'Access denied: Staff credential required' });
        }

        const staffId = decoded.id || decoded.sub;

        // Infrastructure lookups (Redis/DB) return 503 on outage rather than forcibly logging staff out with 401
        try {
            let currentRole: 'manager' | 'admin' = decoded.role;
            let currentPermissions: string[] = Array.isArray(decoded.permissions) ? decoded.permissions : [];

            const keys = [
                `staff_active:${staffId}`,
                `staff_role:${staffId}`,
                `staff_permissions:${staffId}`,
                `staff_revoked_before:${staffId}`,
                ...(decoded.jti ? [`staff_jwt_revoked:${decoded.jti}`] : []),
            ];
            const [cachedStatus, cachedRole, cachedPermissions, revokedBefore, jtiRevoked] =
                await redisClient.mget(...keys);

            if (jtiRevoked === '1' || isTokenIssuedBeforeRevocation(decoded, revokedBefore)) {
                return res.status(401).json({ error: 'Staff session has been revoked' });
            }
            
            if (cachedStatus === '0') {
                return res.status(401).json({ error: 'Staff account not found or disabled' });
            }

            let parsedCachedPermissions: string[] | null = null;
            if (cachedPermissions !== null) {
                try {
                    const parsed = JSON.parse(cachedPermissions);
                    if (Array.isArray(parsed) && parsed.every((p) => typeof p === 'string')) {
                        parsedCachedPermissions = parsed;
                    }
                } catch {
                    parsedCachedPermissions = null;
                }
            }

            if (
                cachedStatus === '1' &&
                (cachedRole === 'manager' || cachedRole === 'admin') &&
                parsedCachedPermissions !== null
            ) {
                currentRole = cachedRole;
                currentPermissions = parsedCachedPermissions;
            } else {
                const [staff] = await db
                    .select({ 
                        isActive: staffUsers.isActive, 
                        role: staffUsers.role,
                        permissions: staffUsers.permissions 
                    })
                    .from(staffUsers)
                    .where(eq(staffUsers.id, staffId))
                    .limit(1);

                if (!staff || !staff.isActive) {
                    await redisClient.set(`staff_active:${staffId}`, '0', 'EX', ACTIVE_CACHE_TTL);
                    return res.status(401).json({ error: 'Staff account not found or disabled' });
                }

                currentRole = staff.role;
                currentPermissions = (staff.permissions as string[]) || [];

                const pipeline = redisClient.pipeline();
                pipeline.set(`staff_active:${staffId}`, '1', 'EX', ACTIVE_CACHE_TTL);
                pipeline.set(`staff_role:${staffId}`, currentRole, 'EX', ACTIVE_CACHE_TTL);
                pipeline.set(`staff_permissions:${staffId}`, JSON.stringify(currentPermissions), 'EX', ACTIVE_CACHE_TTL);
                await pipeline.exec();
            }

            // If role or permissions in Redis/DB drifted from the incoming JWT cookie,
            // re-sign storefront_staff_token preserving the remaining TTL so Edge middleware (proxy.ts)
            // immediately reflects newly granted or revoked permissions without waiting 15 minutes.
            if (haveStaffClaimsDrifted(decoded.role, decoded.permissions, currentRole, currentPermissions)) {
                const remainingSeconds =
                    typeof decoded.exp === 'number'
                        ? Math.floor(decoded.exp - Date.now() / 1000)
                        : ACCESS_TOKEN_MAX_TTL;
                if (remainingSeconds > 0) {
                    const syncedToken = signStaffAccessToken(
                        {
                            id: staffId,
                            email: decoded.email,
                            role: currentRole,
                            permissions: currentPermissions,
                        },
                        remainingSeconds
                    );
                    setStaffAccessCookie(res, syncedToken, remainingSeconds * 1000);
                }
            }

            if (allowedRoles.length > 0 && !allowedRoles.includes(currentRole)) {
                return res.status(403).json({ error: 'Insufficient permissions for this administrative resource' });
            }

            req.staff = {
                id: staffId,
                type: 'staff',
                role: currentRole,
                permissions: currentPermissions,
                email: decoded.email,
                jwtExp: typeof decoded.exp === 'number' ? decoded.exp : undefined,
            };
            req.user = {
                id: req.staff.id,
                role: req.staff.role
            };
            next();
        } catch (err) {
            console.error('Staff Auth Infrastructure Error:', err);
            return res.status(503).json({ error: 'Authentication service temporarily unavailable. Please try again shortly.' });
        }
    };
};

export const requireStaffPermission = (permission: StaffPermission) => {
    return [
        requireStaffAuth(['manager', 'admin']),
        (req: Request, res: Response, next: NextFunction) => {
            if (req.staff?.role === 'admin') {
                return next(); // Admins bypass all permission checks
            }
            const permissions = req.staff?.permissions || [];
            if (!permissions.includes(permission)) {
                return res.status(403).json({
                    error: `Access denied: Missing required permission '${permission}'`
                });
            }
            next();
        }
    ];
};

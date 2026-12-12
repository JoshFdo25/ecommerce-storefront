import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { db } from '../db';
import { staffUsers } from '../db/schema';
import { eq } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { sendEmail } from '../lib/email';
import { timingSafeEqualStrings, DUMMY_BCRYPT_HASH } from '../lib/crypto';
import { recordStaffAuditLog } from '../lib/audit';
import {
    registerStaffSession,
    rotateStaffSession,
    revokeStaffRefreshToken,
    revokeAllStaffSessions,
    blacklistStaffAccessToken,
    detectAndHandleStaffRefreshReuse,
    isTokenIssuedBeforeRevocation,
    signStaffAccessToken,
    verifyStaffAccessToken,
    setStaffCookies,
    clearStaffCookies,
    clearCustomerCookies,
    setStaffAccessCookie,
    haveStaffClaimsDrifted,
    shouldIncludeTokensInBody,
    revokeCustomerRefreshToken,
    blacklistCustomerAccessToken,
    ACCESS_TOKEN_MAX_TTL,
    ACTIVE_CACHE_TTL,
} from '../lib/sessions';

const generateStaffTokens = (staff: { id: string; email: string; role: string; permissions?: string[] }) => {
    const accessToken = signStaffAccessToken(staff);
    const refreshToken = crypto.randomBytes(40).toString('hex');
    return { accessToken, refreshToken };
};

const isPostgresUniqueViolation = (error: any): boolean => {
    return error?.code === '23505' || error?.cause?.code === '23505';
};

/**
 * Prevents dual-session cookie collisions: when staff signs in on a browser
 * that still holds an active customer session, revoke and clear the customer session too.
 */
const clearOpposingCustomerSession = async (req: Request, res: Response): Promise<void> => {
    const existingCustomerRefresh =
        req.cookies?.customer_refresh_token || req.cookies?.storefront_refresh_token;
    if (existingCustomerRefresh) {
        const hashedCustomerRefresh = crypto.createHash('sha256').update(existingCustomerRefresh).digest('hex');
        await revokeCustomerRefreshToken(hashedCustomerRefresh);
    }
    const existingCustomerAccess =
        req.cookies?.storefront_customer_token || req.cookies?.storefront_access_token;
    if (existingCustomerAccess) {
        await blacklistCustomerAccessToken(existingCustomerAccess);
    }
    clearCustomerCookies(res);
};

export const staffLogin = async (req: Request, res: Response) => {
    try {
        const { password } = req.body;
        const email = String(req.body.email).trim().toLowerCase();

        const [staff] = await db
            .select()
            .from(staffUsers)
            .where(eq(staffUsers.email, email))
            .limit(1);

        // Always execute cost-12 bcrypt comparison & return a uniform generic error
        // to eliminate staff email enumeration via status text or response timing.
        const isValidPassword = await bcrypt.compare(
            password,
            staff?.passwordHash || DUMMY_BCRYPT_HASH
        );

        if (!staff || !staff.isActive || !isValidPassword) {
            await recordStaffAuditLog(req, {
                actorStaffId: staff?.id ?? null,
                actorEmail: email,
                action: 'staff.login.failed',
                targetType: 'staff',
                targetId: staff?.id ?? email,
                metadata: {
                    reason: !staff ? 'unknown_email' : !staff.isActive ? 'inactive_account' : 'invalid_password',
                },
            });
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const { accessToken, refreshToken } = generateStaffTokens(staff);
        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');

        await registerStaffSession(
            staff.id,
            hashedToken,
            staff.role,
            (staff.permissions as string[]) || []
        );

        await recordStaffAuditLog(req, {
            actorStaffId: staff.id,
            actorEmail: staff.email,
            action: 'staff.login.success',
            targetType: 'staff',
            targetId: staff.id,
            metadata: { role: staff.role },
        });

        await clearOpposingCustomerSession(req, res);
        setStaffCookies(res, accessToken, refreshToken);

        const staffPayload = {
            id: staff.id,
            email: staff.email,
            role: staff.role,
            permissions: (staff.permissions as string[]) || [],
            firstName: staff.firstName,
            lastName: staff.lastName,
            avatarUrl: staff.avatarUrl
        };

        return res.json(
            shouldIncludeTokensInBody(req)
                ? { accessToken, refreshToken, staff: staffPayload }
                : { staff: staffPayload }
        );
    } catch (error) {
        console.error('Staff Login Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const staffRefresh = async (req: Request, res: Response) => {
    try {
        const { refreshToken } = req.body || {};
        const tokenToVerify = refreshToken || req.cookies?.staff_refresh_token;

        if (!tokenToVerify) {
            clearStaffCookies(res);
            return res.status(400).json({ error: 'Missing staff refresh token' });
        }

        const hashedToken = crypto.createHash('sha256').update(tokenToVerify).digest('hex');

        // Idempotent multi-tab concurrency check (honoring active, revoked & logout status):
        // If another tab recently rotated this token within 30 seconds, return the already generated new tokens.
        const cachedRotation = await redisClient.get(`staff_rotated:${hashedToken}`);
        if (cachedRotation) {
            try {
                const rotationData = JSON.parse(cachedRotation);
                const rotatedStaffId = rotationData.staff?.id;
                const rotatedNewHash = rotationData.refreshToken
                    ? crypto.createHash('sha256').update(rotationData.refreshToken).digest('hex')
                    : null;

                if (rotatedStaffId) {
                    const keys = [
                        `staff_active:${rotatedStaffId}`,
                        `staff_revoked_before:${rotatedStaffId}`,
                        ...(rotatedNewHash ? [`staff_refresh:${rotatedNewHash}`] : []),
                    ];
                    const [activeFlag, revokedBefore, activeNewSessionOwner] = await redisClient.mget(...keys);

                    const sessionStillValid =
                        activeFlag !== '0' &&
                        (!rotatedNewHash || activeNewSessionOwner === rotatedStaffId);

                    let issuedBeforeRevocation = false;
                    if (revokedBefore && rotationData.accessToken) {
                        const decodedCached = jwt.decode(rotationData.accessToken) as { iat?: number; iatMs?: number } | null;
                        issuedBeforeRevocation = decodedCached
                            ? isTokenIssuedBeforeRevocation(decodedCached, revokedBefore)
                            : true;
                    }

                    if (!sessionStillValid || issuedBeforeRevocation) {
                        await redisClient.del(`staff_rotated:${hashedToken}`);
                        clearStaffCookies(res);
                        return res.status(401).json({ error: 'Invalid or expired staff session' });
                    }
                }
                setStaffCookies(res, rotationData.accessToken, rotationData.refreshToken);
                return res.json(
                    shouldIncludeTokensInBody(req)
                        ? rotationData
                        : { staff: rotationData.staff }
                );
            } catch {
                // Ignore parse errors and fall through
            }
        }

        const staffId = await redisClient.get(`staff_refresh:${hashedToken}`);

        if (!staffId) {
            // Detect replay of an already-rotated staff refresh token after its grace window & revoke the token family
            const reused = await detectAndHandleStaffRefreshReuse(hashedToken);
            if (reused) {
                await recordStaffAuditLog(req, {
                    actorStaffId: reused.userId,
                    action: 'staff.token.reuse_detected',
                    targetType: 'session',
                    targetId: reused.familyId,
                    metadata: { familyId: reused.familyId },
                });
            }
            clearStaffCookies(res);
            return res.status(401).json({ error: 'Invalid or expired staff session' });
        }

        const [staff] = await db
            .select()
            .from(staffUsers)
            .where(eq(staffUsers.id, staffId))
            .limit(1);

        if (!staff || !staff.isActive) {
            await revokeAllStaffSessions(staffId, true);
            clearStaffCookies(res);
            return res.status(401).json({ error: 'Staff account not found or disabled' });
        }

        const newTokens = generateStaffTokens(staff);
        const newHashedToken = crypto.createHash('sha256').update(newTokens.refreshToken).digest('hex');

        const responsePayload = {
            accessToken: newTokens.accessToken,
            refreshToken: newTokens.refreshToken,
            staff: {
                id: staff.id,
                email: staff.email,
                role: staff.role,
                permissions: (staff.permissions as string[]) || [],
                firstName: staff.firstName,
                lastName: staff.lastName,
                avatarUrl: staff.avatarUrl
            }
        };

        await rotateStaffSession(
            staff.id,
            hashedToken,
            newHashedToken,
            staff.role,
            (staff.permissions as string[]) || [],
            JSON.stringify(responsePayload)
        );

        setStaffCookies(res, newTokens.accessToken, newTokens.refreshToken);
        return res.json(
            shouldIncludeTokensInBody(req)
                ? responsePayload
                : { staff: responsePayload.staff }
        );
    } catch (error) {
        console.error('Staff Refresh Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const staffLogout = async (req: Request, res: Response) => {
    try {
        const refreshToken = req.body?.refreshToken || req.cookies?.staff_refresh_token;
        if (refreshToken) {
            const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
            await revokeStaffRefreshToken(hashedToken);
        }

        const accessToken =
            req.headers.authorization?.split(' ')[1] ||
            req.cookies?.storefront_staff_token;
        if (accessToken) {
            try {
                const decoded = verifyStaffAccessToken(accessToken);
                await recordStaffAuditLog(req, {
                    actorStaffId: decoded.id || decoded.sub,
                    actorEmail: decoded.email ?? null,
                    action: 'staff.logout',
                    targetType: 'staff',
                    targetId: decoded.id || decoded.sub,
                });
            } catch {
                // Token already expired or invalid
            }
        }
        await blacklistStaffAccessToken(accessToken);

        clearStaffCookies(res);
        return res.json({ message: 'Staff logged out successfully' });
    } catch (error) {
        console.error('Staff Logout Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const acceptStaffInvite = async (req: Request, res: Response) => {
    const { token, password, firstName, lastName } = req.body;
    const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
    const inviteKey = `invite_token:${hashedToken}`;
    let consumedInviteStr: string | null = null;
    let remainingInviteTtl = 172800;

    try {
        // Capture remaining TTL (best effort) and atomically consume the single-use invite token via GETDEL
        // so concurrent duplicate clicks cannot race to insert the same staff email.
        const ttl = await redisClient.ttl(inviteKey);
        if (ttl > 0) remainingInviteTtl = ttl;

        consumedInviteStr = await redisClient.getdel(inviteKey);
        if (!consumedInviteStr) {
            return res.status(400).json({ error: 'Invalid or expired invite token' });
        }

        const inviteData = JSON.parse(consumedInviteStr);
        const email = String(inviteData.email).trim().toLowerCase();
        const { role, permissions = [] } = inviteData;

        // Check if staff user already exists
        const [existingStaff] = await db
            .select()
            .from(staffUsers)
            .where(eq(staffUsers.email, email))
            .limit(1);

        if (existingStaff) {
            consumedInviteStr = null;
            return res.status(409).json({ error: 'Staff account already exists for this email' });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const [newStaff] = await db
            .insert(staffUsers)
            .values({
                email,
                passwordHash,
                role: role as 'manager' | 'admin',
                permissions: role === 'admin' ? [] : (permissions as string[]),
                firstName: firstName || null,
                lastName: lastName || null,
                isActive: true
            })
            .returning();

        // Consumed cleanly — do not restore on any post-commit error
        consumedInviteStr = null;

        const { accessToken, refreshToken } = generateStaffTokens(newStaff);
        const hashedRefreshToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await registerStaffSession(
            newStaff.id,
            hashedRefreshToken,
            newStaff.role,
            (newStaff.permissions as string[]) || []
        );

        await clearOpposingCustomerSession(req, res);
        setStaffCookies(res, accessToken, refreshToken);

        await recordStaffAuditLog(req, {
            actorStaffId: newStaff.id,
            actorEmail: newStaff.email,
            action: 'staff.invite.accepted',
            targetType: 'staff',
            targetId: newStaff.id,
            metadata: { role: newStaff.role, permissions: (newStaff.permissions as string[]) || [] },
        });

        const staffPayload = {
            id: newStaff.id,
            email: newStaff.email,
            role: newStaff.role,
            permissions: (newStaff.permissions as string[]) || [],
            firstName: newStaff.firstName,
            lastName: newStaff.lastName,
            avatarUrl: newStaff.avatarUrl
        };

        return res.status(201).json(
            shouldIncludeTokensInBody(req)
                ? { accessToken, refreshToken, staff: staffPayload }
                : { staff: staffPayload }
        );
    } catch (error) {
        if (isPostgresUniqueViolation(error)) {
            return res.status(409).json({ error: 'Staff account already exists for this email' });
        }
        // Restore invite token if a transient DB/infra error occurred before insert succeeded
        if (consumedInviteStr) {
            await redisClient.set(inviteKey, consumedInviteStr, 'EX', remainingInviteTtl).catch(() => {});
        }
        console.error('Accept Staff Invite Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const staffForgotPassword = async (req: Request, res: Response) => {
    try {
        const email = String(req.body.email).trim().toLowerCase();
        const [staff] = await db
            .select()
            .from(staffUsers)
            .where(eq(staffUsers.email, email))
            .limit(1);

        if (staff && staff.isActive) {
            const token = crypto.randomBytes(32).toString('hex');
            const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

            await redisClient.set(`staff_reset:${email}`, hashedToken, 'EX', 900); // 15 mins

            const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
            const resetLink = `${frontendUrl}/staff/reset-password?token=${token}&email=${encodeURIComponent(email)}`;

            await sendEmail({
                to: email,
                subject: 'Staff Password Reset Request',
                html: `<p>Click <a href="${resetLink}">here</a> to reset your staff password. This link expires in 15 minutes.</p>`
            });
        }

        return res.json({ message: 'If a staff account with that email exists, we sent a password reset link.' });
    } catch (error) {
        console.error('Staff Forgot Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const staffResetPassword = async (req: Request, res: Response) => {
    try {
        const { token, newPassword } = req.body;
        const email = String(req.body.email).trim().toLowerCase();
        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
        const storedToken = await redisClient.get(`staff_reset:${email}`);

        if (!storedToken || !timingSafeEqualStrings(storedToken, hashedToken)) {
            return res.status(400).json({ error: 'Invalid or expired reset token' });
        }

        const newPasswordHash = await bcrypt.hash(newPassword, 12);
        const [updatedStaff] = await db
            .update(staffUsers)
            .set({ passwordHash: newPasswordHash })
            .where(eq(staffUsers.email, email))
            .returning({ id: staffUsers.id });

        await redisClient.del(`staff_reset:${email}`);

        // Immediately revoke all existing staff refresh & access tokens across all devices
        if (updatedStaff?.id) {
            await revokeAllStaffSessions(updatedStaff.id, false);
            await recordStaffAuditLog(req, {
                actorStaffId: updatedStaff.id,
                actorEmail: email,
                action: 'staff.password.reset',
                targetType: 'staff',
                targetId: updatedStaff.id,
            });
        }

        return res.json({ message: 'Staff password has been reset successfully.' });
    } catch (error) {
        console.error('Staff Reset Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getStaffProfile = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id || req.user?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const [staff] = await db
            .select({
                id: staffUsers.id,
                email: staffUsers.email,
                role: staffUsers.role,
                permissions: staffUsers.permissions,
                firstName: staffUsers.firstName,
                lastName: staffUsers.lastName,
                avatarUrl: staffUsers.avatarUrl,
                createdAt: staffUsers.createdAt
            })
            .from(staffUsers)
            .where(eq(staffUsers.id, staffId))
            .limit(1);

        if (!staff) {
            return res.status(404).json({ error: 'Staff member not found' });
        }

        // Keep Redis cache and storefront_staff_token JWT cookie synchronized with authoritative DB role/permissions
        // so Edge middleware (proxy.ts) reflects newly granted or revoked permissions immediately.
        const dbPermissions = Array.isArray(staff.permissions) ? (staff.permissions as string[]) : [];
        if (
            req.staff &&
            haveStaffClaimsDrifted(req.staff.role, req.staff.permissions, staff.role, dbPermissions)
        ) {
            const pipeline = redisClient.pipeline();
            pipeline.set(`staff_role:${staff.id}`, staff.role, 'EX', ACTIVE_CACHE_TTL);
            pipeline.set(`staff_permissions:${staff.id}`, JSON.stringify(dbPermissions), 'EX', ACTIVE_CACHE_TTL);
            await pipeline.exec();

            const remainingSeconds =
                typeof req.staff.jwtExp === 'number'
                    ? Math.floor(req.staff.jwtExp - Date.now() / 1000)
                    : ACCESS_TOKEN_MAX_TTL;
            if (remainingSeconds > 0) {
                const syncedToken = signStaffAccessToken(
                    { id: staff.id, email: staff.email, role: staff.role, permissions: dbPermissions },
                    remainingSeconds
                );
                setStaffAccessCookie(res, syncedToken, remainingSeconds * 1000);
            }
        }

        return res.json(staff);
    } catch (error) {
        console.error('Get Staff Profile Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

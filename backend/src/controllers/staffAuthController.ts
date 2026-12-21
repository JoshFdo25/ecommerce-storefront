import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { db } from '../db';
import { staffUsers } from '../db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { withStaffTransaction } from '../db/utils';
import { redisClient } from '../lib/redis';
import { sendEmail, EmailDeliveryError } from '../lib/email';
import {
    DUMMY_BCRYPT_HASH,
    enforceMinimumResponseTime,
    encryptGracePayload,
    decryptGracePayload,
} from '../lib/crypto';
import { recordStaffAuditLog } from '../lib/audit';
import {
    generateTotpSecret,
    buildOtpAuthUri,
    generateQrCodeDataUrl,
    encryptStaffTotpSecret,
    decryptStaffTotpSecret,
    verifyTotpCodeWithReplayGuard,
    generateRecoveryCodes,
    findMatchingRecoveryCodeIndex,
} from '../lib/totp';
import {
    registerStaffSession,
    rotateStaffSession,
    revokeStaffRefreshToken,
    revokeAllStaffSessions,
    revokeOtherStaffSessions,
    blacklistStaffAccessToken,
    detectAndHandleStaffRefreshReuse,
    isTokenIssuedBeforeRevocation,
    signStaffAccessToken,
    setStaffCookies,
    clearStaffCookies,
    clearCustomerCookies,
    setStaffAccessCookie,
    haveStaffClaimsDrifted,
    shouldIncludeTokensInBody,
    revokeCustomerRefreshToken,
    blacklistCustomerAccessToken,
    acquireRefreshRotationLock,
    releaseRefreshRotationLock,
    waitForConcurrentRefreshRotation,
    consumeMatchingResetToken,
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

        // If TOTP 2FA is enabled on this staff account, issue a short-lived challenge token
        // instead of creating a session until the second factor is verified.
        if (staff.totpEnabled && staff.totpSecretEncrypted) {
            const mfaToken = crypto.randomBytes(32).toString('hex');
            const mfaTokenHash = crypto.createHash('sha256').update(mfaToken).digest('hex');

            const pipeline = redisClient.pipeline();
            pipeline.set(
                `staff_mfa_challenge:${mfaTokenHash}`,
                JSON.stringify({ staffId: staff.id, email: staff.email }),
                'EX',
                300 // 5 minutes
            );
            pipeline.del(`staff_mfa_attempts:${mfaTokenHash}`);
            await pipeline.exec();

            return res.json({
                mfaRequired: true,
                mfaToken,
                email: staff.email,
            });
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
            avatarUrl: staff.avatarUrl,
            totpEnabled: staff.totpEnabled,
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

export const staffVerifyMfaLogin = async (req: Request, res: Response) => {
    try {
        const { mfaToken, code } = req.body;
        const mfaTokenHash = crypto.createHash('sha256').update(mfaToken).digest('hex');
        const challengeKey = `staff_mfa_challenge:${mfaTokenHash}`;
        const attemptsKey = `staff_mfa_attempts:${mfaTokenHash}`;

        const challengeRaw = await redisClient.get(challengeKey);
        if (!challengeRaw) {
            return res.status(401).json({ error: 'MFA session expired. Please sign in again.' });
        }

        const MAX_MFA_ATTEMPTS = 5;
        const attempts = await redisClient.incr(attemptsKey);
        if (attempts === 1) {
            await redisClient.expire(attemptsKey, 300);
        }
        if (attempts > MAX_MFA_ATTEMPTS) {
            await redisClient.del(challengeKey, attemptsKey);
            return res.status(429).json({ error: 'Too many invalid verification attempts. Please sign in again.' });
        }

        const challenge = JSON.parse(challengeRaw) as { staffId: string; email: string };
        const [staff] = await db
            .select()
            .from(staffUsers)
            .where(and(eq(staffUsers.id, challenge.staffId), eq(staffUsers.isActive, true)))
            .limit(1);

        if (!staff || !staff.totpEnabled || !staff.totpSecretEncrypted) {
            await redisClient.del(challengeKey, attemptsKey);
            return res.status(401).json({ error: 'Invalid MFA challenge' });
        }

        const secretBase32 = decryptStaffTotpSecret(staff.totpSecretEncrypted, staff.id);
        if (!secretBase32) {
            return res.status(500).json({ error: 'Failed to validate MFA configuration' });
        }

        let mfaMethod: 'totp' | 'recovery_code' | null = null;

        const isValidTotp = await verifyTotpCodeWithReplayGuard(staff.id, secretBase32, code);
        if (isValidTotp) {
            mfaMethod = 'totp';
        } else {
            // Atomically lock the staff row via FOR UPDATE before checking & removing a single-use
            // recovery code so concurrent MFA login challenges cannot consume the same code twice.
            const recoveryConsumed = await db.transaction(async (tx) => {
                const locked = await tx.execute(sql`
                    SELECT totp_recovery_codes
                    FROM public.staff_users
                    WHERE id = ${staff.id} AND is_active = true AND totp_enabled = true
                    FOR UPDATE
                `);
                const rawCodes = locked.rows[0]?.totp_recovery_codes;
                const lockedRecoveryHashes = Array.isArray(rawCodes) ? (rawCodes as string[]) : [];
                const matchedIdx = findMatchingRecoveryCodeIndex(staff.id, code, lockedRecoveryHashes);
                if (matchedIdx === -1) {
                    return false;
                }
                const remainingCodes = lockedRecoveryHashes.filter((_, idx) => idx !== matchedIdx);
                await tx
                    .update(staffUsers)
                    .set({ totpRecoveryCodes: remainingCodes, updatedAt: new Date() })
                    .where(eq(staffUsers.id, staff.id));
                return true;
            });
            if (recoveryConsumed) {
                mfaMethod = 'recovery_code';
            }
        }

        if (!mfaMethod) {
            await recordStaffAuditLog(req, {
                actorStaffId: staff.id,
                actorEmail: staff.email,
                action: 'staff.login.failed',
                targetType: 'staff',
                targetId: staff.id,
                metadata: { reason: 'invalid_mfa_code' },
            });
            if (attempts >= MAX_MFA_ATTEMPTS) {
                await redisClient.del(challengeKey, attemptsKey);
                return res.status(429).json({ error: 'Too many invalid verification attempts. Please sign in again.' });
            }
            return res.status(401).json({ error: 'Invalid authenticator or recovery code' });
        }

        // Atomically consume the single-use MFA challenge before issuing cookies
        const consumed = await redisClient.getdel(challengeKey);
        await redisClient.del(attemptsKey);
        if (!consumed) {
            return res.status(401).json({ error: 'MFA session expired. Please sign in again.' });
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
            metadata: { role: staff.role, mfaMethod },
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
            avatarUrl: staff.avatarUrl,
            totpEnabled: staff.totpEnabled,
        };

        return res.json(
            shouldIncludeTokensInBody(req)
                ? { accessToken, refreshToken, staff: staffPayload }
                : { staff: staffPayload }
        );
    } catch (error) {
        console.error('Staff MFA Login Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getStaffMfaStatus = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const [staff] = await db
            .select({
                totpEnabled: staffUsers.totpEnabled,
                totpEnabledAt: staffUsers.totpEnabledAt,
                totpRecoveryCodes: staffUsers.totpRecoveryCodes,
            })
            .from(staffUsers)
            .where(and(eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)))
            .limit(1);

        if (!staff) {
            return res.status(404).json({ error: 'Staff member not found' });
        }

        const recoveryCodesCount = Array.isArray(staff.totpRecoveryCodes)
            ? staff.totpRecoveryCodes.length
            : 0;

        return res.json({
            totpEnabled: staff.totpEnabled,
            totpEnabledAt: staff.totpEnabledAt,
            remainingRecoveryCodes: recoveryCodesCount,
        });
    } catch (error) {
        console.error('Get Staff MFA Status Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const setupStaffMfa = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const [staff] = await db
            .select({
                id: staffUsers.id,
                email: staffUsers.email,
                totpEnabled: staffUsers.totpEnabled,
            })
            .from(staffUsers)
            .where(and(eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)))
            .limit(1);

        if (!staff) {
            return res.status(404).json({ error: 'Staff member not found' });
        }
        if (staff.totpEnabled) {
            return res.status(400).json({ error: 'Two-factor authentication is already enabled on this account' });
        }

        const secret = generateTotpSecret();
        const encryptedPending = encryptStaffTotpSecret(secret, staff.id);
        await redisClient.set(`staff_mfa_pending:${staff.id}`, encryptedPending, 'EX', 600); // 10 mins

        const otpauthUrl = buildOtpAuthUri(staff.email, secret);
        const qrCodeDataUrl = await generateQrCodeDataUrl(otpauthUrl);

        return res.json({
            secret,
            otpauthUrl,
            qrCodeDataUrl,
        });
    } catch (error) {
        console.error('Setup Staff MFA Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const enableStaffMfa = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const { currentPassword, code } = req.body;
        const [staff] = await db
            .select()
            .from(staffUsers)
            .where(and(eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)))
            .limit(1);

        if (!staff) {
            return res.status(404).json({ error: 'Staff member not found' });
        }
        if (staff.totpEnabled) {
            return res.status(400).json({ error: 'Two-factor authentication is already enabled' });
        }

        const passwordMatches = await bcrypt.compare(currentPassword, staff.passwordHash);
        if (!passwordMatches) {
            return res.status(400).json({ error: 'Incorrect current password' });
        }

        const pendingKey = `staff_mfa_pending:${staff.id}`;
        const encryptedPending = await redisClient.get(pendingKey);
        if (!encryptedPending) {
            return res.status(400).json({ error: 'MFA setup expired. Please start setup again.' });
        }

        const secretBase32 = decryptStaffTotpSecret(encryptedPending, staff.id);
        if (!secretBase32) {
            await redisClient.del(pendingKey);
            return res.status(400).json({ error: 'Invalid pending MFA setup. Please start setup again.' });
        }

        const isValidCode = await verifyTotpCodeWithReplayGuard(staff.id, secretBase32, code);
        if (!isValidCode) {
            return res.status(400).json({ error: 'Invalid 6-digit authenticator code. Please try again.' });
        }

        const { plainCodes, hashedCodes } = generateRecoveryCodes(staff.id, 8);
        const encryptedSecret = encryptStaffTotpSecret(secretBase32, staff.id);

        await db
            .update(staffUsers)
            .set({
                totpEnabled: true,
                totpSecretEncrypted: encryptedSecret,
                totpRecoveryCodes: hashedCodes,
                totpEnabledAt: new Date(),
                updatedAt: new Date(),
            })
            .where(eq(staffUsers.id, staff.id));

        await redisClient.del(pendingKey);

        // Revoke all other pre-MFA device sessions and re-sign the current device's access cookie
        // with an iatMs strictly after staff_revoked_before so this session continues seamlessly.
        const currentRefreshToken = req.cookies?.staff_refresh_token;
        const currentRefreshHash = currentRefreshToken
            ? crypto.createHash('sha256').update(currentRefreshToken).digest('hex')
            : null;
        const revokedOtherSessions = await revokeOtherStaffSessions(staff.id, currentRefreshHash);
        await new Promise((resolve) => setTimeout(resolve, 2));

        const remainingSeconds =
            typeof req.staff?.jwtExp === 'number'
                ? Math.max(60, Math.floor(req.staff.jwtExp - Date.now() / 1000))
                : ACCESS_TOKEN_MAX_TTL;
        const freshAccessToken = signStaffAccessToken(
            {
                id: staff.id,
                email: staff.email,
                role: staff.role,
                permissions: (staff.permissions as string[]) || [],
            },
            remainingSeconds
        );
        setStaffAccessCookie(res, freshAccessToken, remainingSeconds * 1000);

        await recordStaffAuditLog(req, {
            actorStaffId: staff.id,
            actorEmail: staff.email,
            action: 'staff.mfa.enabled',
            targetType: 'staff',
            targetId: staff.id,
            metadata: { recoveryCodesIssued: plainCodes.length, revokedOtherSessions },
        });

        return res.json({
            enabled: true,
            recoveryCodes: plainCodes,
            revokedOtherSessions,
        });
    } catch (error) {
        console.error('Enable Staff MFA Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const disableStaffMfa = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const { currentPassword, code } = req.body;
        const [staff] = await db
            .select()
            .from(staffUsers)
            .where(and(eq(staffUsers.id, staffId), eq(staffUsers.isActive, true)))
            .limit(1);

        if (!staff) {
            return res.status(404).json({ error: 'Staff member not found' });
        }
        if (!staff.totpEnabled || !staff.totpSecretEncrypted) {
            return res.status(400).json({ error: 'Two-factor authentication is not enabled' });
        }

        const passwordMatches = await bcrypt.compare(currentPassword, staff.passwordHash);
        if (!passwordMatches) {
            return res.status(400).json({ error: 'Incorrect current password' });
        }

        const secretBase32 = decryptStaffTotpSecret(staff.totpSecretEncrypted, staff.id);
        if (!secretBase32) {
            return res.status(500).json({ error: 'Unable to validate stored MFA secret' });
        }

        const storedRecoveryHashes = Array.isArray(staff.totpRecoveryCodes)
            ? (staff.totpRecoveryCodes as string[])
            : [];
        const validTotp = await verifyTotpCodeWithReplayGuard(staff.id, secretBase32, code);
        const validRecoveryIdx = validTotp
            ? -1
            : findMatchingRecoveryCodeIndex(staff.id, code, storedRecoveryHashes);

        if (!validTotp && validRecoveryIdx === -1) {
            return res.status(400).json({ error: 'Invalid authenticator or recovery code' });
        }

        await db
            .update(staffUsers)
            .set({
                totpEnabled: false,
                totpSecretEncrypted: null,
                totpRecoveryCodes: [],
                totpEnabledAt: null,
                updatedAt: new Date(),
            })
            .where(eq(staffUsers.id, staff.id));

        await recordStaffAuditLog(req, {
            actorStaffId: staff.id,
            actorEmail: staff.email,
            action: 'staff.mfa.disabled',
            targetType: 'staff',
            targetId: staff.id,
            metadata: { method: validTotp ? 'totp' : 'recovery_code' },
        });

        return res.json({ enabled: false });
    } catch (error) {
        console.error('Disable Staff MFA Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

async function resolveStaffGraceRotation(
    hashedToken: string,
    cachedRotation: string,
    req: Request,
    res: Response
): Promise<boolean> {
    try {
        const decryptedJson = decryptGracePayload(cachedRotation, 'staff', hashedToken);
        if (!decryptedJson) {
            return false;
        }
        const rotationData = JSON.parse(decryptedJson);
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
                res.status(401).json({ error: 'Invalid or expired staff session' });
                return true;
            }
        }
        setStaffCookies(res, rotationData.accessToken, rotationData.refreshToken);
        res.json(
            shouldIncludeTokensInBody(req)
                ? rotationData
                : { staff: rotationData.staff }
        );
        return true;
    } catch {
        // Ignore parse errors and fall through
        return false;
    }
}

export const staffRefresh = async (req: Request, res: Response) => {
    try {
        const { refreshToken } = req.body || {};
        const tokenToVerify = refreshToken || req.cookies?.staff_refresh_token;

        if (!tokenToVerify) {
            clearStaffCookies(res);
            return res.status(400).json({ error: 'Missing staff refresh token' });
        }

        const hashedToken = crypto.createHash('sha256').update(tokenToVerify).digest('hex');
        const rotatedKey = `staff_rotated:${hashedToken}`;
        const refreshKey = `staff_refresh:${hashedToken}`;
        const lockKey = `staff_refresh_lock:${hashedToken}`;

        // 1. Fast-path idempotent 30s multi-tab concurrency check (no lock needed when already rotated)
        const fastCachedRotation = await redisClient.get(rotatedKey);
        if (fastCachedRotation && await resolveStaffGraceRotation(hashedToken, fastCachedRotation, req, res)) {
            return;
        }

        // 2. Acquire per-hash claim lock to serialize simultaneous staff refresh attempts for the same token
        let lockToken = await acquireRefreshRotationLock(lockKey);

        if (!lockToken) {
            const waited = await waitForConcurrentRefreshRotation(rotatedKey, lockKey);
            if (waited.cachedRotation && await resolveStaffGraceRotation(hashedToken, waited.cachedRotation, req, res)) {
                return;
            }

            if (!waited.lockReleased) {
                return res.status(503).json({
                    error: 'Staff session refresh is already in progress. Please retry shortly.',
                });
            }

            const tokenStillPresent = await redisClient.exists(refreshKey);
            if (!tokenStillPresent) {
                const lateCachedRotation = await redisClient.get(rotatedKey);
                if (lateCachedRotation && await resolveStaffGraceRotation(hashedToken, lateCachedRotation, req, res)) {
                    return;
                }
                clearStaffCookies(res);
                return res.status(401).json({ error: 'Invalid or expired staff session' });
            }

            lockToken = await acquireRefreshRotationLock(lockKey);
            if (!lockToken) {
                const retryWait = await waitForConcurrentRefreshRotation(rotatedKey, lockKey);
                if (retryWait.cachedRotation && await resolveStaffGraceRotation(hashedToken, retryWait.cachedRotation, req, res)) {
                    return;
                }
                return res.status(503).json({
                    error: 'Staff session refresh is already in progress. Please retry shortly.',
                });
            }
        }

        try {
            // 3. Double-check grace cache inside lock in case another worker rotated just before we acquired the lock
            const lockedCachedRotation = await redisClient.get(rotatedKey);
            if (lockedCachedRotation && await resolveStaffGraceRotation(hashedToken, lockedCachedRotation, req, res)) {
                return;
            }

            const staffId = await redisClient.get(refreshKey);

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

            // Explicit column projection (Final L1): avoids loading passwordHash or encrypted MFA secrets
            const [staff] = await db
                .select({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    permissions: staffUsers.permissions,
                    firstName: staffUsers.firstName,
                    lastName: staffUsers.lastName,
                    avatarUrl: staffUsers.avatarUrl,
                    isActive: staffUsers.isActive,
                    totpEnabled: staffUsers.totpEnabled,
                })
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
                    avatarUrl: staff.avatarUrl,
                    totpEnabled: staff.totpEnabled,
                }
            };

            const encryptedGracePayload = encryptGracePayload(
                JSON.stringify(responsePayload),
                'staff',
                hashedToken
            );

            await rotateStaffSession(
                staff.id,
                hashedToken,
                newHashedToken,
                staff.role,
                (staff.permissions as string[]) || [],
                encryptedGracePayload
            );

            setStaffCookies(res, newTokens.accessToken, newTokens.refreshToken);
            return res.json(
                shouldIncludeTokensInBody(req)
                    ? responsePayload
                    : { staff: responsePayload.staff }
            );
        } finally {
            await releaseRefreshRotationLock(lockKey, lockToken);
        }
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
        const blacklistResult = await blacklistStaffAccessToken(accessToken);
        if (blacklistResult.newlyRevoked && blacklistResult.staffId) {
            await recordStaffAuditLog(req, {
                actorStaffId: blacklistResult.staffId,
                actorEmail: blacklistResult.email ?? null,
                action: 'staff.logout',
                targetType: 'staff',
                targetId: blacklistResult.staffId,
            });
        }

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

        // Check if staff user already exists (minimal existence projection — Final L1)
        const [existingStaff] = await db
            .select({ id: staffUsers.id })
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
            .returning({
                id: staffUsers.id,
                email: staffUsers.email,
                role: staffUsers.role,
                permissions: staffUsers.permissions,
                firstName: staffUsers.firstName,
                lastName: staffUsers.lastName,
                avatarUrl: staffUsers.avatarUrl,
                totpEnabled: staffUsers.totpEnabled,
            });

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
            avatarUrl: newStaff.avatarUrl,
            totpEnabled: newStaff.totpEnabled,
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
            await redisClient.set(inviteKey, consumedInviteStr, 'EX', remainingInviteTtl).catch(() => { });
        }
        console.error('Accept Staff Invite Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const staffForgotPassword = async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
        const email = String(req.body.email).trim().toLowerCase();
        const [staff] = await db
            .select({
                id: staffUsers.id,
                isActive: staffUsers.isActive,
            })
            .from(staffUsers)
            .where(eq(staffUsers.email, email))
            .limit(1);

        if (staff && staff.isActive) {
            const token = crypto.randomBytes(32).toString('hex');
            const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

            await redisClient.set(`staff_reset:${email}`, hashedToken, 'EX', 900); // 15 mins

            const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
            const resetLink = `${frontendUrl}/staff/reset-password?token=${token}&email=${encodeURIComponent(email)}`;

            try {
                await sendEmail({
                    to: email,
                    subject: 'Staff Password Reset Request',
                    html: `<p>Click <a href="${resetLink}">here</a> to reset your staff password. This link expires in 15 minutes.</p>`
                });
            } catch (emailErr) {
                await redisClient.del(`staff_reset:${email}`).catch(() => { });
                throw emailErr;
            }
        }

        await enforceMinimumResponseTime(startedAt);
        return res.json({ message: 'If a staff account with that email exists, we sent a password reset link.' });
    } catch (error) {
        if (error instanceof EmailDeliveryError) {
            return res.status(503).json({
                error: 'Unable to send password reset email right now. Please try again shortly.'
            });
        }
        console.error('Staff Forgot Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const staffResetPassword = async (req: Request, res: Response) => {
    const email = String(req.body.email).trim().toLowerCase();
    const resetKey = `staff_reset:${email}`;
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
        const [updatedStaff] = await db
            .update(staffUsers)
            .set({ passwordHash: newPasswordHash, updatedAt: new Date() })
            .where(and(eq(staffUsers.email, email), eq(staffUsers.isActive, true)))
            .returning({ id: staffUsers.id });

        // Token was legitimately evaluated against DB — do not restore on post-check failure
        consumedTtlSec = 0;

        if (!updatedStaff?.id) {
            return res.status(400).json({ error: 'Invalid or expired reset token' });
        }

        // Immediately revoke all existing staff refresh & access tokens across all devices
        await revokeAllStaffSessions(updatedStaff.id, false);
        clearStaffCookies(res);
        await recordStaffAuditLog(req, {
            actorStaffId: updatedStaff.id,
            actorEmail: email,
            action: 'staff.password.reset',
            targetType: 'staff',
            targetId: updatedStaff.id,
        });

        return res.json({ message: 'Staff password has been reset successfully.' });
    } catch (error) {
        // Restore reset token only if a transient infrastructure error occurred before DB commit
        if (consumedTtlSec > 0) {
            await redisClient.set(resetKey, hashedToken, 'EX', consumedTtlSec).catch(() => { });
        }
        console.error('Staff Reset Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getStaffProfile = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const [staff] = await withStaffTransaction(staffId, async (tx) => {
            return await tx
                .select({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    permissions: staffUsers.permissions,
                    firstName: staffUsers.firstName,
                    lastName: staffUsers.lastName,
                    avatarUrl: staffUsers.avatarUrl,
                    totpEnabled: staffUsers.totpEnabled,
                    createdAt: staffUsers.createdAt
                })
                .from(staffUsers)
                .where(eq(staffUsers.id, staffId))
                .limit(1);
        });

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

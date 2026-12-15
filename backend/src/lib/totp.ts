import crypto from 'crypto';
import QRCode from 'qrcode';
import { getStaffJwtSecret } from './jwt';
import {
    encryptScopedSecret,
    decryptScopedSecret,
    timingSafeEqualStrings,
} from './crypto';
import { redisClient } from './redis';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_ISSUER = 'Acme Store Staff';
const TOTP_REPLAY_TTL_SECONDS = 90; // Covers [-1, 0, +1] 30-second steps

export function base32Encode(buffer: Buffer): string {
    let bits = 0;
    let value = 0;
    let output = '';

    for (let i = 0; i < buffer.length; i++) {
        value = (value << 8) | buffer[i];
        bits += 8;
        while (bits >= 5) {
            output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }
    return output;
}

export function base32Decode(encoded: string): Buffer {
    const cleaned = encoded.toUpperCase().replace(/[^A-Z2-7]/g, '');
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];

    for (let i = 0; i < cleaned.length; i++) {
        const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
        if (idx === -1) continue;
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            bytes.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(bytes);
}

/**
 * Generates a 160-bit cryptographically random Base32 TOTP secret (RFC 6238 / RFC 4226).
 */
export function generateTotpSecret(): string {
    return base32Encode(crypto.randomBytes(20));
}

/**
 * Computes a 6-digit RFC 4226 HOTP code for the given counter step.
 */
export function computeHotp(secretBase32: string, counter: number): string {
    const key = base32Decode(secretBase32);
    const counterBuf = Buffer.alloc(8);
    const high = Math.floor(counter / 0x100000000);
    const low = counter >>> 0;
    counterBuf.writeUInt32BE(high, 0);
    counterBuf.writeUInt32BE(low, 4);

    const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary =
        ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);

    return String(binary % 10 ** TOTP_DIGITS).padStart(TOTP_DIGITS, '0');
}

/**
 * Generates the current TOTP code for a secret (useful for verification & tests).
 */
export function generateTotpCode(secretBase32: string, timestampMs: number = Date.now()): string {
    const step = Math.floor(timestampMs / 1000 / TOTP_PERIOD_SECONDS);
    return computeHotp(secretBase32, step);
}

/**
 * Verifies a 6-digit TOTP code across a ±window step tolerance (default ±1 step = ±30s)
 * and enforces single-use replay protection per (staffId, timeStep) in Redis.
 */
export async function verifyTotpCodeWithReplayGuard(
    staffId: string,
    secretBase32: string,
    rawCode: string,
    windowSteps = 1
): Promise<boolean> {
    const normalized = rawCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(normalized)) {
        return false;
    }

    const currentStep = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS);
    let matchedStep: number | null = null;

    for (let offset = -windowSteps; offset <= windowSteps; offset++) {
        const step = currentStep + offset;
        const expected = computeHotp(secretBase32, step);
        if (timingSafeEqualStrings(normalized, expected)) {
            matchedStep = step;
        }
    }

    if (matchedStep === null) {
        return false;
    }

    // Atomic anti-replay claim: a valid 6-digit code cannot be replayed twice within its validity window
    const replayKey = `staff_totp_used:${staffId}:${matchedStep}`;
    const claimed = await redisClient.set(replayKey, '1', 'EX', TOTP_REPLAY_TTL_SECONDS, 'NX');
    return claimed === 'OK';
}

export function buildOtpAuthUri(email: string, secretBase32: string): string {
    const label = encodeURIComponent(`${TOTP_ISSUER}:${email}`);
    const issuer = encodeURIComponent(TOTP_ISSUER);
    return `otpauth://totp/${label}?secret=${secretBase32}&issuer=${issuer}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`;
}

export async function generateQrCodeDataUrl(otpauthUrl: string): Promise<string> {
    return await QRCode.toDataURL(otpauthUrl, {
        errorCorrectionLevel: 'M',
        margin: 2,
        width: 220,
    });
}

/**
 * Encrypts a staff TOTP secret with AES-256-GCM bound via AAD to `staffId`.
 */
export function encryptStaffTotpSecret(secretBase32: string, staffId: string): string {
    return encryptScopedSecret(secretBase32, getStaffJwtSecret(), 'staff-totp-secret:v1', staffId);
}

/**
 * Decrypts a stored staff TOTP secret bound to `staffId`.
 */
export function decryptStaffTotpSecret(encrypted: string, staffId: string): string | null {
    return decryptScopedSecret(encrypted, getStaffJwtSecret(), 'staff-totp-secret:v1', staffId);
}

/**
 * Normalizes a human-entered recovery code (e.g. "ab12-cd34" -> "AB12CD34").
 */
export function normalizeRecoveryCode(rawCode: string): string {
    return rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashRecoveryCode(staffId: string, rawCode: string): string {
    const normalized = normalizeRecoveryCode(rawCode);
    return crypto
        .createHmac('sha256', getStaffJwtSecret())
        .update(`recovery:${staffId}:${normalized}`)
        .digest('hex');
}

/**
 * Generates `count` single-use human-readable recovery codes (format: XXXX-XXXX)
 * along with their staff-scoped HMAC-SHA256 digests for database storage.
 */
export function generateRecoveryCodes(
    staffId: string,
    count = 8
): { plainCodes: string[]; hashedCodes: string[] } {
    const plainCodes: string[] = [];
    const hashedCodes: string[] = [];

    for (let i = 0; i < count; i++) {
        const hex = crypto.randomBytes(4).toString('hex').toUpperCase(); // 8 hex chars (32 bits each)
        const formatted = `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
        plainCodes.push(formatted);
        hashedCodes.push(hashRecoveryCode(staffId, formatted));
    }

    return { plainCodes, hashedCodes };
}

/**
 * Constant-time check of a recovery code against stored hashes.
 * Returns the matched index (or -1 if none matched).
 */
export function findMatchingRecoveryCodeIndex(
    staffId: string,
    rawCode: string,
    storedHashedCodes: string[]
): number {
    const normalized = normalizeRecoveryCode(rawCode);
    if (normalized.length !== 8 || !Array.isArray(storedHashedCodes) || storedHashedCodes.length === 0) {
        return -1;
    }

    const candidateHash = hashRecoveryCode(staffId, normalized);
    let matchedIdx = -1;
    for (let i = 0; i < storedHashedCodes.length; i++) {
        if (timingSafeEqualStrings(candidateHash, storedHashedCodes[i])) {
            matchedIdx = i;
        }
    }
    return matchedIdx;
}

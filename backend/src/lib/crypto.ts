import crypto from 'crypto';
import { getCustomerJwtSecret, getStaffJwtSecret } from './jwt';

/**
 * Valid cost-12 bcrypt hash used for dummy constant-time password verification
 * when a login email does not exist or is inactive, eliminating account-enumeration
 * timing side-channels (~150ms difference between missing vs existing accounts).
 */
export const DUMMY_BCRYPT_HASH =
    '$2b$12$aVQN8fyMT0gecaWOaiN8qOW.T9.c7BsqdSTTg./HWUIQDwiDuzv02';

/**
 * Constant-time string comparison resistant to timing side-channels.
 * Compares SHA-256 digests so crypto.timingSafeEqual always receives
 * fixed 32-byte buffers without leaking the expected secret's length.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
    const digestA = crypto.createHash('sha256').update(a, 'utf8').digest();
    const digestB = crypto.createHash('sha256').update(b, 'utf8').digest();
    return crypto.timingSafeEqual(digestA, digestB);
}

/**
 * Pads responses to a minimum duration (+ cryptographic random jitter) so endpoints
 * like forgot-password cannot be probed for account existence via latency differences.
 */
export async function enforceMinimumResponseTime(
    startedAtMs: number,
    minDurationMs = 450,
    jitterMs = 100
): Promise<void> {
    const targetDuration = minDurationMs + (jitterMs > 0 ? crypto.randomInt(0, jitterMs + 1) : 0);
    const remaining = targetDuration - (Date.now() - startedAtMs);
    if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
    }
}

const ENVELOPE_VERSION = 'v1';
const HKDF_SALT = Buffer.from('acme-store-hkdf-salt-v1', 'utf8');

function deriveAes256Key(secretMaterial: string, info: string): Buffer {
    return Buffer.from(
        crypto.hkdfSync('sha256', Buffer.from(secretMaterial, 'utf8'), HKDF_SALT, Buffer.from(info, 'utf8'), 32)
    );
}

/**
 * Encrypts sensitive payloads with AES-256-GCM using a purpose-derived HKDF key
 * and Additional Authenticated Data (AAD) bound to the specific context/entity.
 */
export function encryptScopedSecret(
    plaintext: string,
    secretMaterial: string,
    purpose: string,
    aadContext: string
): string {
    const key = deriveAes256Key(secretMaterial, purpose);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`${purpose}:${aadContext}`, 'utf8'));

    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return `${ENVELOPE_VERSION}:${iv.toString('base64url')}:${authTag.toString('base64url')}:${ciphertext.toString('base64url')}`;
}

/**
 * Decrypts and authenticates an AES-256-GCM envelope produced by `encryptScopedSecret`.
 * Returns `null` if malformed, tampered, wrong key/purpose, or mismatched AAD context.
 */
export function decryptScopedSecret(
    envelope: string,
    secretMaterial: string,
    purpose: string,
    aadContext: string
): string | null {
    try {
        const parts = envelope.split(':');
        if (parts.length !== 4 || parts[0] !== ENVELOPE_VERSION) {
            return null;
        }
        const iv = Buffer.from(parts[1], 'base64url');
        const authTag = Buffer.from(parts[2], 'base64url');
        const ciphertext = Buffer.from(parts[3], 'base64url');

        if (iv.length !== 12 || authTag.length !== 16) {
            return null;
        }

        const key = deriveAes256Key(secretMaterial, purpose);
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(`${purpose}:${aadContext}`, 'utf8'));
        decipher.setAuthTag(authTag);

        const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        return plaintext.toString('utf8');
    } catch {
        return null;
    }
}

/**
 * Encrypts 30-second refresh rotation grace payloads before storing in Redis
 * so raw access/refresh tokens never exist in plaintext inside Redis.
 */
export function encryptGracePayload(
    plaintextJson: string,
    domain: 'customer' | 'staff',
    oldTokenHash: string
): string {
    const secret = domain === 'staff' ? getStaffJwtSecret() : getCustomerJwtSecret();
    return encryptScopedSecret(plaintextJson, secret, `grace-cache:${domain}:v1`, oldTokenHash);
}

/**
 * Decrypts 30-second refresh rotation grace payloads read from Redis.
 */
export function decryptGracePayload(
    envelope: string,
    domain: 'customer' | 'staff',
    oldTokenHash: string
): string | null {
    const secret = domain === 'staff' ? getStaffJwtSecret() : getCustomerJwtSecret();
    return decryptScopedSecret(envelope, secret, `grace-cache:${domain}:v1`, oldTokenHash);
}

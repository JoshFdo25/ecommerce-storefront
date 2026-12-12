import crypto from 'crypto';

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

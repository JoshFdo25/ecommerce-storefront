import { Request, Response, NextFunction } from 'express';

const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
// Official Cloudflare Always-Pass testing secret (fallback only when NODE_ENV !== 'production')
const CLOUDFLARE_DEV_TEST_SECRET = '1x0000000000000000000000000000000AA';
const PLACEHOLDER_TURNSTILE_SECRETS = new Set([
    'your_cloudflare_turnstile_secret_key',
    'your_turnstile_secret_key',
]);
// Official Cloudflare dummy test keys (1x... always-pass, 2x... always-fail, 3x... already-spent)
const CLOUDFLARE_TEST_SECRET_REGEX = /^[123]x0{30}/i;

function getValidatedProductionTurnstileSecret(): string {
    const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim() || '';
    if (!secretKey || PLACEHOLDER_TURNSTILE_SECRETS.has(secretKey)) {
        throw new Error('FATAL: TURNSTILE_SECRET_KEY must be set to a real Cloudflare Turnstile secret key in production');
    }
    if (CLOUDFLARE_TEST_SECRET_REGEX.test(secretKey)) {
        throw new Error('FATAL: TURNSTILE_SECRET_KEY cannot use a Cloudflare dummy test secret (1x/2x/3x...) in production');
    }
    return secretKey;
}

/**
 * Startup validation guard ensuring a real Cloudflare Turnstile secret key is configured
 * in production before accepting auth traffic (prevents shipping Cloudflare's always-pass test key).
 */
export function assertTurnstileConfig(): void {
    if (process.env.NODE_ENV === 'production') {
        getValidatedProductionTurnstileSecret();
    }
}

export const verifyTurnstile = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const cfToken = req.body?.cfToken;
        const isProduction = process.env.NODE_ENV === 'production';

        let secretKey = '';
        if (isProduction) {
            try {
                secretKey = getValidatedProductionTurnstileSecret();
            } catch (configErr: any) {
                console.error('[Turnstile]', configErr?.message || configErr);
                return res.status(503).json({
                    error: 'Security verification service is unavailable. Please contact support.',
                });
            }
        } else {
            secretKey = process.env.TURNSTILE_SECRET_KEY?.trim() || CLOUDFLARE_DEV_TEST_SECRET;
        }

        if (typeof cfToken !== 'string' || cfToken.trim().length === 0) {
            return res.status(400).json({
                error: 'Security verification (CAPTCHA) is required. Please complete the check and try again.',
            });
        }

        const formData = new URLSearchParams();
        formData.append('secret', secretKey);
        formData.append('response', cfToken.trim());
        if (req.ip) {
            formData.append('remoteip', req.ip);
        }

        const response = await fetch(TURNSTILE_VERIFY_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: formData.toString(),
            signal: AbortSignal.timeout(5000),
        });

        if (!response.ok) {
            console.error(`[Turnstile] Verification HTTP error: ${response.status}`);
            return res.status(503).json({
                error: 'Unable to verify security check right now. Please try again.',
            });
        }

        const result = (await response.json()) as {
            success: boolean;
            'error-codes'?: string[];
        };

        if (!result.success) {
            console.warn('[Turnstile] Verification failed:', result['error-codes']);
            return res.status(400).json({
                error: 'Security verification failed or expired. Please complete the CAPTCHA again.',
            });
        }

        return next();
    } catch (error) {
        console.error('[Turnstile] Verification exception:', error);
        return res.status(503).json({
            error: 'Unable to verify security check right now. Please try again.',
        });
    }
};

import Stripe from 'stripe';

const STRIPE_API_VERSION: Stripe.LatestApiVersion = '2026-08-26.dahlia';

/**
 * Explicit allowlist of supported 2-decimal Stripe currencies and their official
 * Stripe minimum charge thresholds in minor units (cents/pence) (M2).
 * Zero-decimal currencies (e.g. JPY) are excluded so minor-unit division by 100
 * stays invariant across backend and frontend formatters.
 */
export const SUPPORTED_STRIPE_CURRENCIES = {
    usd: { code: 'usd', minMinorUnits: 50 },
    eur: { code: 'eur', minMinorUnits: 50 },
    gbp: { code: 'gbp', minMinorUnits: 30 },
    cad: { code: 'cad', minMinorUnits: 50 },
    aud: { code: 'aud', minMinorUnits: 50 },
    sgd: { code: 'sgd', minMinorUnits: 50 },
    lkr: { code: 'lkr', minMinorUnits: 500 },
} as const;

/**
 * Payment statuses representing orders where payment was actually submitted or settled
 * (excluding unpaid/failed/canceled abandoned checkout drafts). Used as the canonical
 * filter for Customer Order History and the Staff Portal "Placed Orders" view.
 */
export const PLACED_ORDER_PAYMENT_STATUSES = [
    'processing',
    'paid',
    'partially_refunded',
    'refunded',
    'disputed',
    'refund_required',
] as const;

export type SupportedStripeCurrency = keyof typeof SUPPORTED_STRIPE_CURRENCIES;

export function isSupportedStripeCurrency(value: string): value is SupportedStripeCurrency {
    return Object.prototype.hasOwnProperty.call(SUPPORTED_STRIPE_CURRENCIES, value);
}

export function getStoreCurrency(): SupportedStripeCurrency {
    const configured = process.env.STORE_CURRENCY?.trim().toLowerCase() || 'usd';
    return isSupportedStripeCurrency(configured) ? configured : 'usd';
}

export function getStripeMinimumChargeMinorUnits(currency: string = getStoreCurrency()): number {
    const normalized = currency.trim().toLowerCase();
    return isSupportedStripeCurrency(normalized)
        ? SUPPORTED_STRIPE_CURRENCIES[normalized].minMinorUnits
        : SUPPORTED_STRIPE_CURRENCIES.usd.minMinorUnits;
}

export function formatCurrencyMinorUnits(amountMinorUnits: number, currency: string = getStoreCurrency()): string {
    const normalized = currency.trim().toLowerCase();
    const isoCode = isSupportedStripeCurrency(normalized) ? normalized.toUpperCase() : 'USD';
    return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: isoCode,
    }).format(amountMinorUnits / 100);
}

export function sanitizeErrorForLog(err: unknown): Record<string, unknown> {
    if (!err || typeof err !== 'object') {
        return { message: String(err) };
    }
    const e = err as Record<string, any>;
    return {
        ...(e.name ? { name: String(e.name) } : {}),
        ...(e.type ? { type: String(e.type) } : {}),
        ...(e.code || e.cause?.code ? { code: String(e.code || e.cause?.code) } : {}),
        ...(typeof e.statusCode === 'number' ? { statusCode: e.statusCode } : {}),
        message: String(e.message || 'Unknown error'),
    };
}

const PLACEHOLDER_STRIPE_SECRETS = new Set([
    'sk_test_...',
    'sk_live_...',
    'sk_test_your_stripe_secret_key',
    'sk_live_your_stripe_secret_key',
    'your_stripe_secret_key',
]);

const PLACEHOLDER_WEBHOOK_SECRETS = new Set([
    'whsec_...',
    'whsec_your_webhook_secret',
    'your_stripe_webhook_secret',
]);

const STRIPE_SECRET_KEY_REGEX = /^(?:sk|rk)_(?:test|live)_[A-Za-z0-9_]{16,}$/;
const STRIPE_WEBHOOK_SECRET_REGEX = /^whsec_[A-Za-z0-9_]{12,}$/;

let stripeInstance: Stripe | null = null;
let stripeInstanceKey: string | null = null;

/**
 * Startup configuration guard validating Stripe API and webhook credentials (H1).
 * - In production (`NODE_ENV === 'production'`): fails closed on missing, placeholder,
 *   malformed, or test-mode (`sk_test_` / `rk_test_`) keys unless staging explicitly sets
 *   `STRIPE_ALLOW_TEST_KEYS_IN_PRODUCTION=true`.
 * - In development/test: fails closed if a live key (`sk_live_` / `rk_live_`) is accidentally
 *   loaded locally unless `STRIPE_ALLOW_LIVE_KEYS_IN_DEV=true`, and warns if keys are missing.
 */
export function assertStripeConfig(): void {
    const isProd = process.env.NODE_ENV === 'production';
    const secretKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';
    const rawCurrency = process.env.STORE_CURRENCY?.trim().toLowerCase();

    if (rawCurrency && !isSupportedStripeCurrency(rawCurrency)) {
        const allowed = Object.keys(SUPPORTED_STRIPE_CURRENCIES).join(', ');
        throw new Error(
            `FATAL: STORE_CURRENCY "${rawCurrency}" is not supported. Allowed 2-decimal currencies: ${allowed}`
        );
    }

    const isPlaceholderSecret = !secretKey || PLACEHOLDER_STRIPE_SECRETS.has(secretKey) || secretKey.includes('...');
    const isPlaceholderWebhook = !webhookSecret || PLACEHOLDER_WEBHOOK_SECRETS.has(webhookSecret) || webhookSecret.includes('...');

    if (isProd) {
        if (isPlaceholderSecret || !STRIPE_SECRET_KEY_REGEX.test(secretKey)) {
            throw new Error(
                'FATAL: STRIPE_SECRET_KEY must be set to a valid Stripe secret/restricted key in production'
            );
        }

        const isTestKey = secretKey.startsWith('sk_test_') || secretKey.startsWith('rk_test_');
        if (isTestKey && process.env.STRIPE_ALLOW_TEST_KEYS_IN_PRODUCTION !== 'true') {
            throw new Error(
                'FATAL: STRIPE_SECRET_KEY cannot use a Stripe test key (sk_test_/rk_test_) in production (set STRIPE_ALLOW_TEST_KEYS_IN_PRODUCTION=true only for staging)'
            );
        }

        if (isPlaceholderWebhook || !STRIPE_WEBHOOK_SECRET_REGEX.test(webhookSecret)) {
            throw new Error(
                'FATAL: STRIPE_WEBHOOK_SECRET must be set to a valid Stripe webhook signing secret (whsec_...) in production'
            );
        }
        return;
    }

    // Non-production guardrails
    const isLiveKey = secretKey.startsWith('sk_live_') || secretKey.startsWith('rk_live_');
    if (isLiveKey && process.env.STRIPE_ALLOW_LIVE_KEYS_IN_DEV !== 'true') {
        throw new Error(
            'FATAL: Refusing to boot in non-production with a LIVE Stripe key (sk_live_/rk_live_). Use a test key (sk_test_...) for development.'
        );
    }

    if (isPlaceholderSecret) {
        console.warn('[STRIPE WARNING] STRIPE_SECRET_KEY is not configured; checkout endpoints will fail until set.');
    }
    if (isPlaceholderWebhook) {
        console.warn('[STRIPE WARNING] STRIPE_WEBHOOK_SECRET is not configured; Stripe webhooks will reject all events until set.');
    }
}

/**
 * Lazily returns a configured Stripe SDK client so importing controllers never
 * depends on module-evaluation order relative to `dotenv.config()`.
 */
export function getStripeClient(): Stripe {
    const secretKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
    if (!secretKey) {
        throw new Error('STRIPE_SECRET_KEY is not configured');
    }

    if (!stripeInstance || stripeInstanceKey !== secretKey) {
        stripeInstance = new Stripe(secretKey, {
            apiVersion: STRIPE_API_VERSION,
            maxNetworkRetries: 2,
            timeout: 15000,
        });
        stripeInstanceKey = secretKey;
    }

    return stripeInstance;
}

export function getStripeWebhookSecret(): string {
    const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim() || '';
    if (!secret) {
        throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
    }
    return secret;
}

export type CancelPaymentIntentOutcome =
    | 'canceled'
    | 'already_canceled'
    | 'already_succeeded'
    | 'already_processing'
    | 'failed';

/**
 * Attempts to cancel a Stripe PaymentIntent cleanly, classifying terminal and in-flight
 * state races (`already_succeeded` / `already_processing` / `already_canceled`) instead
 * of throwing unhandled errors.
 */
export async function cancelPaymentIntentSafely(
    paymentIntentId: string,
    reason: Stripe.PaymentIntentCancelParams.CancellationReason = 'abandoned'
): Promise<CancelPaymentIntentOutcome> {
    try {
        const stripe = getStripeClient();
        await stripe.paymentIntents.cancel(
            paymentIntentId,
            { cancellation_reason: reason },
            { idempotencyKey: `pi_cancel_${paymentIntentId}_${reason}` }
        );
        return 'canceled';
    } catch (err: any) {
        if (err?.code === 'payment_intent_unexpected_state') {
            const currentStatus = err?.payment_intent?.status ?? err?.raw?.payment_intent?.status;
            if (currentStatus === 'canceled') return 'already_canceled';
            if (currentStatus === 'succeeded') return 'already_succeeded';
            if (currentStatus === 'processing') return 'already_processing';
        }
        console.error('[Stripe] Failed to cancel PaymentIntent:', {
            paymentIntentId,
            reason,
            error: sanitizeErrorForLog(err),
        });
        return 'failed';
    }
}

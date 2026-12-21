import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import path from 'path';
import rateLimit from 'express-rate-limit';
import cookieParser from 'cookie-parser';

import { stripeWebhook } from './controllers/checkoutController';
import authRoutes from './routes/auth';
import cartRoutes from './routes/cart';
import checkoutRoutes from './routes/checkout';
import catalogRoutes from './routes/catalog';

import profileRoutes from './routes/profileRoutes';
import productRoutes from './routes/productRoutes';
import adminRoutes from './routes/adminRoutes';
import { startInventorySweeper, stopInventorySweeper } from './jobs/inventorySweeper';
import { RedisRateLimitStore } from './lib/rateLimitStore';
import { closeRedisClient } from './lib/redis';
import { assertJwtSecretsConfigured } from './lib/jwt';
import { assertEmailConfig } from './lib/email';
import { assertTurnstileConfig } from './middleware/turnstile';
import { assertStripeConfig } from './lib/stripe';
import { assertDatabaseConfig, closeDatabasePool } from './db';

dotenv.config({ path: path.resolve(__dirname, '../../.env.local') });
assertDatabaseConfig();
assertJwtSecretsConfigured();
assertEmailConfig();
assertTurnstileConfig();
assertStripeConfig();

/**
 * Validates production deployment topology (FRONTEND_URL, COOKIE_DOMAIN, TRUST_PROXY)
 * so misconfigured reverse-proxy or cross-domain cookie settings are caught at boot.
 */
function assertProductionTopologyConfig(): void {
    if (process.env.NODE_ENV !== 'production') return;

    const frontendUrlRaw = process.env.FRONTEND_URL?.trim() || '';
    if (!frontendUrlRaw) {
        throw new Error('FATAL: FRONTEND_URL must be set to your public HTTPS storefront URL in production');
    }
    let parsedFrontend: URL;
    try {
        parsedFrontend = new URL(frontendUrlRaw);
    } catch {
        throw new Error(`FATAL: FRONTEND_URL is not a valid URL: "${frontendUrlRaw}"`);
    }
    if (parsedFrontend.protocol !== 'https:') {
        throw new Error('FATAL: FRONTEND_URL must use https:// in production');
    }
    if (parsedFrontend.hostname === 'localhost' || parsedFrontend.hostname === '127.0.0.1') {
        throw new Error('FATAL: FRONTEND_URL cannot point to localhost in production');
    }

    const cookieDomain = process.env.COOKIE_DOMAIN?.trim().toLowerCase() || '';
    if (cookieDomain === 'localhost' || cookieDomain === '127.0.0.1') {
        throw new Error('FATAL: COOKIE_DOMAIN cannot be set to localhost in production');
    }
    if (cookieDomain) {
        const normalizedCookieHost = cookieDomain.replace(/^\./, '');
        const frontendHost = parsedFrontend.hostname.toLowerCase();
        if (frontendHost !== normalizedCookieHost && !frontendHost.endsWith(`.${normalizedCookieHost}`)) {
            console.warn(
                `[TOPOLOGY WARNING] COOKIE_DOMAIN ("${cookieDomain}") does not match FRONTEND_URL host ("${frontendHost}"). SameSite=Lax cookies may not be sent to the storefront.`
            );
        }
    }

    if (process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY.trim() === '') {
        console.warn(
            '[TOPOLOGY WARNING] TRUST_PROXY is unset in production (defaulting to 1 hop). Set TRUST_PROXY explicitly to match your reverse proxy count (e.g. 1 for Render/Railway/Cloudflare, 2 for Cloudflare+NGINX, or false if directly exposed).'
        );
    }
}

assertProductionTopologyConfig();

const app = express();
const port = process.env.PORT || 5000;

// Trust the configured number of reverse proxy hops so req.ip reflects the real client IP
// for rate limiting & Turnstile verification. Override with TRUST_PROXY ('1', '2', 'loopback', or 'false').
const trustProxyEnv = process.env.TRUST_PROXY?.trim();
if (trustProxyEnv === 'false' || trustProxyEnv === '0') {
    app.set('trust proxy', false);
} else if (trustProxyEnv && /^\d+$/.test(trustProxyEnv)) {
    app.set('trust proxy', parseInt(trustProxyEnv, 10));
} else if (trustProxyEnv) {
    app.set('trust proxy', trustProxyEnv);
} else {
    app.set('trust proxy', 1);
}

// Security & Middlewares
app.use(helmet());

// NOTE: Stripe webhooks must use raw body buffer for signature verification (L1: explicit 512kb ceiling)
app.post('/api/v1/webhooks/stripe', express.raw({ type: 'application/json', limit: '512kb' }), stripeWebhook);

// General parsers
app.use(express.json({ type: ['application/json', 'application/json; charset=utf-8'], limit: '10kb' }));
app.use(cookieParser());

// Strict CORS baseline for Next.js frontend (strip any trailing slash so Origin matching never breaks)
const allowedFrontendOrigin = (process.env.FRONTEND_URL || 'http://localhost:3000').trim().replace(/\/+$/, '');
const corsOptions = {
    origin: allowedFrontendOrigin,
    credentials: true, // required for HttpOnly cookies
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Checkout-Mode'],
};
app.use(cors(corsOptions));

// Defense-in-depth CSRF Origin / Fetch-Metadata guard on cookie-authenticated mutations.
// Complements SameSite=Lax by blocking cross-site & compromised sibling-subdomain requests
// even on empty-body or multipart POST/PUT/DELETE endpoints.
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const AUTH_COOKIE_NAMES = [
    'storefront_customer_token',
    'customer_refresh_token',
    'storefront_staff_token',
    'staff_refresh_token',
];
app.use('/api/v1/', (req, res, next) => {
    if (!MUTATING_METHODS.has(req.method)) return next();

    const hasAuthCookie = AUTH_COOKIE_NAMES.some((name) => Boolean(req.cookies?.[name]));
    if (!hasAuthCookie) return next();

    const secFetchSite = req.get('sec-fetch-site')?.trim().toLowerCase();
    if (secFetchSite === 'cross-site') {
        return res.status(403).json({ error: 'Cross-site state-changing request rejected' });
    }

    const originHeader = req.get('origin')?.trim().replace(/\/+$/, '');
    if (originHeader) {
        if (originHeader !== allowedFrontendOrigin) {
            return res.status(403).json({ error: 'Invalid request origin' });
        }
        return next();
    }

    const refererHeader = req.get('referer')?.trim();
    if (refererHeader) {
        try {
            const refererOrigin = new URL(refererHeader).origin;
            if (refererOrigin !== allowedFrontendOrigin) {
                return res.status(403).json({ error: 'Invalid request referer origin' });
            }
        } catch {
            return res.status(403).json({ error: 'Invalid request referer' });
        }
    }

    return next();
});

const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: process.env.NODE_ENV === 'development' ? 10000 : 1000, // 1000 requests per IP per 15 mins
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:api:' }),
});
app.use('/api/v1/', apiLimiter);

// Routes
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/cart', cartRoutes);
app.use('/api/v1/checkout', checkoutRoutes);
app.use('/api/v1/catalog', catalogRoutes);

app.use('/api/v1/profile', profileRoutes);
app.use('/api/v1/products', productRoutes);
app.use('/api/v1/admin', adminRoutes);
app.use('/api/v1/staff', adminRoutes);

// Healthcheck
app.get('/api/v1/health', (req, res) => {
    res.json({ status: 'ok', message: 'E-Commerce API is running' });
});

// Start Cron Jobs
startInventorySweeper();

const server = app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
});

let shuttingDown = false;
async function gracefulShutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[Server] Received ${signal}; stopping scheduled jobs, closing HTTP server, and draining connections...`);

    // Stop cron schedules immediately so no new background sweep starts while pools are draining (Final L2)
    stopInventorySweeper();

    const forceExitTimer = setTimeout(() => {
        console.error('[Server] Graceful shutdown timed out after 10s; forcing exit.');
        process.exit(1);
    }, 10_000);
    forceExitTimer.unref();

    server.close(async () => {
        const results = await Promise.allSettled([
            closeDatabasePool(),
            closeRedisClient(),
        ]);

        const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (failures.length > 0) {
            for (const f of failures) {
                console.error('[Server] Error draining resource during shutdown:', f.reason);
            }
            process.exit(1);
        }

        console.log('[Server] Scheduled jobs, PostgreSQL pool, and Redis client drained cleanly.');
        process.exit(0);
    });
}

process.on('SIGTERM', () => { void gracefulShutdown('SIGTERM'); });
process.on('SIGINT', () => { void gracefulShutdown('SIGINT'); });

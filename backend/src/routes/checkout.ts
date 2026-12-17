import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
    createCheckoutSession,
    cancelCheckoutSession,
    getCheckoutStatus,
} from '../controllers/checkoutController';
import { validateRequest } from '../middleware/validate';
import { CheckoutSchema, CancelCheckoutSchema } from '../schemas';
import { optionalCustomerAuth, checkoutCustomerAuth, rejectStaffSession } from '../middleware/customerAuth';
import { RedisRateLimitStore } from '../lib/rateLimitStore';

const router = Router();

// Dedicated Redis-backed rate limiters to prevent Denial-of-Inventory & Stripe API flooding (H2)
const checkoutCreateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: process.env.NODE_ENV === 'development' ? 60 : 12,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many checkout attempts. Please wait a few minutes and try again.' },
    store: new RedisRateLimitStore({ prefix: 'rl:checkout:create:' }),
});

const checkoutStatusLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: process.env.NODE_ENV === 'development' ? 120 : 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many payment status checks. Please wait a moment.' },
    store: new RedisRateLimitStore({ prefix: 'rl:checkout:status:' }),
});

router.post(
    '/',
    checkoutCreateLimiter,
    rejectStaffSession,
    checkoutCustomerAuth,
    validateRequest(CheckoutSchema),
    createCheckoutSession
);

router.post(
    '/:orderId/cancel',
    checkoutCreateLimiter,
    rejectStaffSession,
    checkoutCustomerAuth,
    validateRequest(CancelCheckoutSchema),
    cancelCheckoutSession
);

router.get('/status', checkoutStatusLimiter, optionalCustomerAuth, getCheckoutStatus);

export default router;

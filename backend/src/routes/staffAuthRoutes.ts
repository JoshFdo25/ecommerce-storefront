import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { 
    staffLogin, 
    staffRefresh, 
    staffLogout, 
    acceptStaffInvite, 
    staffForgotPassword, 
    staffResetPassword, 
    getStaffProfile 
} from '../controllers/staffAuthController';
import { validateRequest } from '../middleware/validate';
import { requireStaffAuth } from '../middleware/staffAuth';
import { verifyTurnstile } from '../middleware/turnstile';
import { RedisRateLimitStore } from '../lib/rateLimitStore';
import { LoginSchema, ForgotPasswordSchema, ResetPasswordSchema, AcceptInviteSchema } from '../schemas';

const router = Router();

const staffLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { error: 'Too many failed login attempts, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    store: new RedisRateLimitStore({ prefix: 'rl:staff:login:' }),
});

const staffForgotPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { error: 'Too many password reset requests, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:staff:forgot:' }),
});

const staffResetPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many password reset attempts, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:staff:reset:' }),
});

const staffAcceptInviteLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many invitation attempts, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:staff:invite:' }),
});

const staffRefreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { error: 'Too many token refresh requests, please try again shortly' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:staff:refresh:' }),
});

router.post('/login', staffLoginLimiter, validateRequest(LoginSchema), verifyTurnstile, staffLogin);
router.post('/refresh', staffRefreshLimiter, staffRefresh);
router.post('/logout', staffLogout);
router.post('/accept-invite', staffAcceptInviteLimiter, validateRequest(AcceptInviteSchema), acceptStaffInvite);
router.post('/forgot-password', staffForgotPasswordLimiter, validateRequest(ForgotPasswordSchema), verifyTurnstile, staffForgotPassword);
router.post('/reset-password', staffResetPasswordLimiter, validateRequest(ResetPasswordSchema), staffResetPassword);
router.get('/me', requireStaffAuth(), getStaffProfile);

export default router;

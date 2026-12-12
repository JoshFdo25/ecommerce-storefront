import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { register, login, refresh, forgotPassword, resetPassword, verifyEmail, logout } from '../controllers/authController';
import { validateRequest } from '../middleware/validate';
import { verifyTurnstile } from '../middleware/turnstile';
import { RedisRateLimitStore } from '../lib/rateLimitStore';
import { RegisterSchema, LoginSchema, ForgotPasswordSchema, ResetPasswordSchema, VerifyEmailSchema } from '../schemas';

const router = Router();

// Strict Rate Limiter specifically for Login (5 failed attempts / 15m per IP)
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { error: 'Too many failed login attempts from this IP, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    store: new RedisRateLimitStore({ prefix: 'rl:cust:login:' }),
});

// Rate limiter for customer registration to prevent OTP email flooding (10 / 1h)
const registerLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: { error: 'Too many registration attempts from this IP, please try again after an hour' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:cust:register:' }),
});

// Rate limiter for email OTP verification to complement per-email attempt lockout (10 / 15m)
const verifyEmailLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many verification attempts from this IP, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:cust:verify:' }),
});

// Rate limiter for password reset email requests to prevent email bombing (5 / 15m)
const forgotPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { error: 'Too many password reset requests from this IP, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:cust:forgot:' }),
});

// Rate limiter for password reset token submission (10 / 15m)
const resetPasswordLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    message: { error: 'Too many password reset attempts from this IP, please try again after 15 minutes' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:cust:reset:' }),
});

// Rate limiter for token refresh to prevent refresh endpoint abuse (60 / 15m)
const refreshLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    message: { error: 'Too many token refresh requests, please try again shortly' },
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisRateLimitStore({ prefix: 'rl:cust:refresh:' }),
});

router.post('/register', registerLimiter, validateRequest(RegisterSchema), verifyTurnstile, register);
router.post('/login', loginLimiter, validateRequest(LoginSchema), verifyTurnstile, login);
router.post('/verify-email', verifyEmailLimiter, validateRequest(VerifyEmailSchema), verifyEmail);
router.post('/refresh', refreshLimiter, refresh);
router.post('/forgot-password', forgotPasswordLimiter, validateRequest(ForgotPasswordSchema), verifyTurnstile, forgotPassword);
router.post('/reset-password', resetPasswordLimiter, validateRequest(ResetPasswordSchema), resetPassword);
router.post('/logout', logout);

export default router;

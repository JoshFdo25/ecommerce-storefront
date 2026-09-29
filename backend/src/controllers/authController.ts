import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { db } from '../db';
import { users, userProfiles, cartItems, products } from '../db/schema';
import { eq } from 'drizzle-orm';
import { sql } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { withUserTransaction } from '../db/utils';
import { sendEmail } from '../lib/email';

// Helper to generate tokens
const generateTokens = (user: { id: string, role: string }) => {
    const accessToken = jwt.sign({ id: user.id, role: user.role }, process.env.JWT_SECRET!, { expiresIn: '15m' });
    const refreshToken = crypto.randomBytes(40).toString('hex');
    return { accessToken, refreshToken };
};

// Helper to set cookies
const setAuthCookies = (res: Response, accessToken: string, refreshToken: string) => {
    const cookieOptions = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'strict' as const,
        domain: process.env.COOKIE_DOMAIN || 'localhost',
    };
    res.cookie('access_token', accessToken, { ...cookieOptions, maxAge: 15 * 60 * 1000 }); // 15m
    res.cookie('refresh_token', refreshToken, { ...cookieOptions, maxAge: 14 * 24 * 60 * 60 * 1000 }); // 14d
};

export const register = async (req: Request, res: Response) => {
    try {
        const { email, password, firstName, lastName } = req.body;

        // Check if user already exists
        const existingUser = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingUser.length > 0) {
            return res.status(409).json({ error: 'Email already in use' });
        }

        // Generate 6-digit OTP
        const otp = Math.floor(100000 + Math.random() * 900000).toString();

        // Hash password before putting in Redis
        const passwordHash = await bcrypt.hash(password, 12);

        // Store pending user in Redis
        const pendingUser = {
            email,
            passwordHash,
            firstName,
            lastName
        };

        await redisClient.set(`pending_user:${email}`, JSON.stringify({ otp, user: pendingUser }), 'EX', 900); // 15 mins

        // Send OTP email
        await sendEmail({
            to: email,
            subject: 'Verify your Acme Store account',
            html: `<h2>Welcome to Acme Store!</h2><p>Your verification code is: <strong>${otp}</strong></p><p>This code expires in 15 minutes.</p>`
        });

        return res.status(200).json({ message: 'OTP sent to email' });
    } catch (error) {
        console.error('Registration Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const verifyEmail = async (req: Request, res: Response) => {
    try {
        const { email, otp, guestSessionId, paymentIntentId } = req.body;

        const pendingStr = await redisClient.get(`pending_user:${email}`);
        if (!pendingStr) {
            return res.status(400).json({ error: 'OTP expired or invalid' });
        }

        const pendingData = JSON.parse(pendingStr);
        if (pendingData.otp !== otp) {
            return res.status(400).json({ error: 'Incorrect OTP' });
        }

        const { passwordHash, firstName, lastName } = pendingData.user;

        // Transaction to create User and Profile
        const newUser = await db.transaction(async (tx) => {
            const [user] = await tx.insert(users).values({ email, passwordHash }).returning({ id: users.id, role: users.role });

            await tx.insert(userProfiles).values({
                userId: user.id,
                firstName: firstName || null,
                lastName: lastName || null,
            });

            // Link specific guest order if requested
            if (paymentIntentId) {
                await tx.execute(sql`
                    UPDATE orders 
                    SET user_id = ${user.id} 
                    WHERE stripe_payment_intent_id = ${paymentIntentId} AND shipping_address->>'email' = ${email} AND user_id IS NULL
                `);
            }

            return user;
        });

        // Delete pending user
        await redisClient.del(`pending_user:${email}`);

        const { accessToken, refreshToken } = generateTokens(newUser);

        // Hash refresh token for storage
        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await redisClient.set(`refresh_token:${newUser.id}`, hashedToken, 'EX', 1209600); // 14 days

        // Guest Cart Migration logic
        if (guestSessionId) {
            const redisKey = `guest_cart:${guestSessionId}`;
            const guestCart = await redisClient.hgetall(redisKey);

            if (Object.keys(guestCart).length > 0) {
                await withUserTransaction(newUser.id, async (tx) => {
                    for (const [productId, dataStr] of Object.entries(guestCart)) {
                        const data = JSON.parse(dataStr);

                        const productResult = await tx.execute(sql`
                            SELECT stock_quantity FROM products WHERE id = ${productId} FOR UPDATE
                        `);
                        const availableStock = productResult.rows[0]?.stock_quantity || 0;

                        if (availableStock > 0) {
                            await tx.execute(sql`
                                INSERT INTO cart_items (user_id, product_id, quantity)
                                VALUES (${newUser.id}, ${productId}, LEAST(${data.quantity}::int, ${availableStock}::int))
                                ON CONFLICT (user_id, product_id)
                                DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, ${availableStock}::int)
                            `);
                        }
                    }
                });
                await redisClient.del(redisKey);
            }
        }

        setAuthCookies(res, accessToken, refreshToken);
        return res.status(201).json({ accessToken, refreshToken, user: newUser });
    } catch (error) {
        console.error('Verify Email Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const login = async (req: Request, res: Response) => {
    try {
        const { email, password, guestSessionId, paymentIntentId } = req.body;

        const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

        if (!user || user.isDeleted) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, user.id)).limit(1);

        const isValidPassword = await bcrypt.compare(password, user.passwordHash);
        if (!isValidPassword) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const { accessToken, refreshToken } = generateTokens(user);

        const hashedToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await redisClient.set(`refresh_token:${user.id}`, hashedToken, 'EX', 1209600);

        // Link specific guest order if requested
        if (paymentIntentId) {
            await db.execute(sql`
                UPDATE orders 
                SET user_id = ${user.id} 
                WHERE stripe_payment_intent_id = ${paymentIntentId} AND shipping_address->>'email' = ${email} AND user_id IS NULL
            `);
        }

        // Guest Cart Migration logic utilizing the RLS context wrapper
        if (guestSessionId) {
            const redisKey = `guest_cart:${guestSessionId}`;
            const guestCart = await redisClient.hgetall(redisKey);

            if (Object.keys(guestCart).length > 0) {
                // Must use withUserTransaction to inject auth.uid() into the Postgres context
                await withUserTransaction(user.id, async (tx) => {
                    for (const [productId, dataStr] of Object.entries(guestCart)) {
                        const data = JSON.parse(dataStr);

                        // FOR UPDATE lock to prevent inventory race conditions during cart migration
                        const productResult = await tx.execute(sql`
                            SELECT stock_quantity FROM products WHERE id = ${productId} FOR UPDATE
                        `);
                        const availableStock = productResult.rows[0]?.stock_quantity || 0;

                        if (availableStock > 0) {
                            await tx.execute(sql`
                                INSERT INTO cart_items (user_id, product_id, quantity)
                                VALUES (${user.id}, ${productId}, LEAST(${data.quantity}::int, ${availableStock}::int))
                                ON CONFLICT (user_id, product_id)
                                DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, ${availableStock}::int)
                            `);
                        }
                    }
                });
                await redisClient.del(redisKey);
            }
        }

        setAuthCookies(res, accessToken, refreshToken);
        return res.json({ 
            accessToken, 
            refreshToken, 
            user: { 
                id: user.id, 
                role: user.role,
                firstName: profile?.firstName,
                lastName: profile?.lastName,
                avatarUrl: profile?.avatarUrl
            } 
        });
    } catch (error) {
        console.error('Login Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const refresh = async (req: Request, res: Response) => {
    try {
        const { refreshToken } = req.body || {};
        // In a real app, you might extract the token from cookies.
        // We'll allow either body or cookie for flexibility
        const tokenToVerify = refreshToken || req.cookies?.refresh_token;

        const accessToken = req.cookies?.access_token;
        const decoded = jwt.decode(accessToken) as { id: string } | null;
        const userId = decoded?.id;

        if (!tokenToVerify || !userId) {
            return res.status(400).json({ error: 'Missing token or user ID' });
        }

        const hashedToken = crypto.createHash('sha256').update(tokenToVerify).digest('hex');
        const storedToken = await redisClient.get(`refresh_token:${userId}`);

        if (!storedToken || storedToken !== hashedToken) {
            return res.status(401).json({ error: 'Invalid or expired refresh token' });
        }

        // Fetch user to re-issue
        const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
        if (!user || user.isDeleted) {
            return res.status(401).json({ error: 'User not found or deleted' });
        }

        const [profile] = await db.select().from(userProfiles).where(eq(userProfiles.userId, user.id)).limit(1);

        const newTokens = generateTokens(user);

        // Rotate token
        const newHashedToken = crypto.createHash('sha256').update(newTokens.refreshToken).digest('hex');
        await redisClient.set(`refresh_token:${user.id}`, newHashedToken, 'EX', 1209600);

        setAuthCookies(res, newTokens.accessToken, newTokens.refreshToken);
        return res.json({ 
            accessToken: newTokens.accessToken, 
            refreshToken: newTokens.refreshToken,
            user: { 
                id: user.id, 
                role: user.role,
                firstName: profile?.firstName,
                lastName: profile?.lastName,
                avatarUrl: profile?.avatarUrl
            }
        });
    } catch (error) {
        console.error('Refresh Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const forgotPassword = async (req: Request, res: Response) => {
    try {
        const { email } = req.body;

        const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);

        if (user && !user.isDeleted) {
            const token = crypto.randomBytes(32).toString('hex');
            const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

            await redisClient.set(`reset_token:${email}`, hashedToken, 'EX', 900); // 15 mins

            // Calculate frontend URL. In dev, NEXT_PUBLIC_API_URL is http://localhost:5000/api/v1
            // So we default to http://localhost:3000 if not easily parseable.
            const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
            const resetLink = `${frontendUrl}/reset-password?token=${token}&email=${encodeURIComponent(email)}`;

            await sendEmail({
                to: email,
                subject: 'Password Reset Request',
                html: `<p>Click <a href="${resetLink}">here</a> to reset your password. This link expires in 15 minutes.</p>`
            });
        }

        // Generic response
        return res.json({ message: 'If an account with that email exists, we sent a password reset link.' });
    } catch (error) {
        console.error('Forgot Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const resetPassword = async (req: Request, res: Response) => {
    try {
        const { email, token, newPassword } = req.body;

        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
        const storedToken = await redisClient.get(`reset_token:${email}`);

        if (!storedToken || storedToken !== hashedToken) {
            return res.status(400).json({ error: 'Invalid or expired reset token' });
        }

        const newPasswordHash = await bcrypt.hash(newPassword, 12);

        await db.update(users).set({ passwordHash: newPasswordHash }).where(eq(users.email, email));
        await redisClient.del(`reset_token:${email}`);

        return res.json({ message: 'Password has been reset successfully.' });
    } catch (error) {
        console.error('Reset Password Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const logout = async (req: Request, res: Response) => {
    try {
        const userId = (req as any).user?.id;
        
        if (userId) {
            // Invalidate the refresh token in Redis
            await redisClient.del(`refresh_token:${userId}`);
        }

        const cookieOptions = {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'strict' as const,
            domain: process.env.COOKIE_DOMAIN || 'localhost',
        };

        res.clearCookie('access_token', cookieOptions);
        res.clearCookie('refresh_token', cookieOptions);

        return res.json({ message: 'Logged out successfully' });
    } catch (error) {
        console.error('Logout Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const acceptInvite = async (req: Request, res: Response) => {
    try {
        const { token, password, firstName, lastName } = req.body;

        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
        const inviteDataStr = await redisClient.get(`invite_token:${hashedToken}`);

        if (!inviteDataStr) {
            return res.status(400).json({ error: 'Invalid or expired invite token' });
        }

        const inviteData = JSON.parse(inviteDataStr);
        const { email, role } = inviteData;

        // Check if user already exists
        const existingUser = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingUser.length > 0) {
            return res.status(409).json({ error: 'User already exists' });
        }

        const passwordHash = await bcrypt.hash(password, 12);

        // Transaction to create User and Profile
        const newUser = await db.transaction(async (tx) => {
            const [user] = await tx.insert(users).values({ 
                email, 
                passwordHash,
                role
            }).returning({ id: users.id, role: users.role });

            await tx.insert(userProfiles).values({
                userId: user.id,
                firstName: firstName || null,
                lastName: lastName || null,
            });

            return user;
        });

        // Delete invite token
        await redisClient.del(`invite_token:${hashedToken}`);

        const { accessToken, refreshToken } = generateTokens(newUser);

        // Hash refresh token for storage
        const hashedRefreshToken = crypto.createHash('sha256').update(refreshToken).digest('hex');
        await redisClient.set(`refresh_token:${newUser.id}`, hashedRefreshToken, 'EX', 1209600); // 14 days

        setAuthCookies(res, accessToken, refreshToken);
        return res.status(201).json({ accessToken, refreshToken, user: newUser });
    } catch (error) {
        console.error('Accept Invite Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

import { z } from 'zod';

export const RegisterSchema = z.object({
    email: z.string().email(),
    password: z.string()
        .min(8, "Password must be at least 8 characters long")
        .regex(/[a-z]/, "Password must contain at least one lowercase letter")
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[0-9]/, "Password must contain at least one number")
        .regex(/[^a-zA-Z0-9]/, "Password must contain at least one special character"),
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
    guestSessionId: z.string().optional(),
    cfToken: z.string().optional()
}).strict();

export const LoginSchema = z.object({
    email: z.string().email(),
    password: z.string(),
    guestSessionId: z.string().optional(),
    cfToken: z.string().optional(),
    paymentIntentId: z.string().optional()
}).strict();

export const ForgotPasswordSchema = z.object({
    email: z.string().email(),
    cfToken: z.string().optional()
}).strict();

export const VerifyEmailSchema = z.object({
    email: z.string().email(),
    otp: z.string().length(6),
    guestSessionId: z.string().optional(),
    paymentIntentId: z.string().optional()
}).strict();

export const ResetPasswordSchema = z.object({
    email: z.string().email(),
    token: z.string(),
    newPassword: z.string()
        .min(8, "Password must be at least 8 characters long")
        .regex(/[a-z]/, "Password must contain at least one lowercase letter")
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[0-9]/, "Password must contain at least one number")
        .regex(/[^a-zA-Z0-9]/, "Password must contain at least one special character"),
}).strict();

export const CartItemSchema = z.object({
    productId: z.string().uuid(),
    quantity: z.number().int().positive()
}).strict();

export const CartMutationSchema = z.object({
    guestSessionId: z.string().optional(),
    item: CartItemSchema
}).strict();

export const CheckoutSchema = z.object({
    guestSessionId: z.string().optional(),
    shippingAddress: z.object({
        email: z.string().email(),
        firstName: z.string(),
        lastName: z.string(),
        mobile: z.string(),
        addressLine1: z.string(),
        city: z.string(),
        state: z.string(),
        postalCode: z.string(),
        saveInfo: z.boolean().optional()
    })
    // Note: totalAmount is deliberately EXCLUDED to prevent payload manipulation. 
    // The server calculates the price dynamically.
}).strict();

export const SearchQuerySchema = z.object({
    q: z.string().optional().default(""), // search query string
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    cursor: z.string().optional(),
    categoryId: z.string().uuid().optional(),
    categorySlug: z.string().optional(),
    minPrice: z.coerce.number().int().min(0).optional(),
    maxPrice: z.coerce.number().int().min(0).optional(),
    attributes: z.string().optional(), // Expected as JSON string
}).strict();

export const AcceptInviteSchema = z.object({
    token: z.string(),
    password: z.string()
        .min(8, "Password must be at least 8 characters long")
        .regex(/[a-z]/, "Password must contain at least one lowercase letter")
        .regex(/[A-Z]/, "Password must contain at least one uppercase letter")
        .regex(/[0-9]/, "Password must contain at least one number")
        .regex(/[^a-zA-Z0-9]/, "Password must contain at least one special character"),
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
}).strict();

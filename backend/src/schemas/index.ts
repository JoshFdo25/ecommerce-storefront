import { z } from 'zod';

const NormalizedEmailSchema = z.string().trim().toLowerCase().email('Invalid email format');

export const RegisterSchema = z.object({
    email: NormalizedEmailSchema,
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
    email: NormalizedEmailSchema,
    password: z.string(),
    guestSessionId: z.string().optional(),
    cfToken: z.string().optional(),
    paymentIntentId: z.string().optional()
}).strict();

export const ForgotPasswordSchema = z.object({
    email: NormalizedEmailSchema,
    cfToken: z.string().optional()
}).strict();

export const VerifyEmailSchema = z.object({
    email: NormalizedEmailSchema,
    otp: z.string().length(6),
    guestSessionId: z.string().optional(),
    paymentIntentId: z.string().optional()
}).strict();

export const ResetPasswordSchema = z.object({
    email: NormalizedEmailSchema,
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
        email: NormalizedEmailSchema,
        firstName: z.string(),
        lastName: z.string(),
        mobile: z.string(),
        addressLine1: z.string(),
        addressLine2: z.string().optional().nullable(),
        city: z.string(),
        state: z.string(),
        postalCode: z.string(),
        label: z.string().optional(),
        saveInfo: z.boolean().optional()
    })
    // Note: totalAmount is deliberately EXCLUDED to prevent payload manipulation. 
    // The server calculates the price dynamically.
}).strict();

export const SearchQuerySchema = z.object({
    q: z.string().optional().default(""), // search query string
    limit: z.coerce.number().int().min(1).max(100).optional().default(20),
    page: z.coerce.number().int().min(1).optional(),
    categoryId: z.string().uuid().optional(),
    categorySlug: z.string().optional(),
    subcategorySlug: z.string().optional(),
    minPrice: z.coerce.number().int().min(0).optional(),
    maxPrice: z.coerce.number().int().min(0).optional(),
    attributes: z.string().optional(), // Expected as JSON string
    sort: z.enum(['price_asc', 'price_desc', 'newest']).optional(),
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

export const StaffPermissions = [
    'catalog:read',
    'catalog:write',
    'catalog:delete',
    'orders:read',
    'orders:write',
    'customers:read',
    'analytics:read'
] as const;

export type StaffPermission = typeof StaffPermissions[number];

export const CreateInviteSchema = z.object({
    email: NormalizedEmailSchema,
    role: z.enum(['admin', 'manager']),
    permissions: z.array(z.enum(StaffPermissions)).optional(),
}).strict();

export const UpdateMemberSchema = z.object({
    role: z.enum(['admin', 'manager']).optional(),
    permissions: z.array(z.enum(StaffPermissions)).optional(),
    isActive: z.boolean().optional(),
}).strict();

export const AddressItemSchema = z.object({
    id: z.string().optional(),
    label: z.string().max(50).optional(),
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
    addressLine1: z.string().max(255).optional(),
    addressLine2: z.string().max(255).optional().nullable(),
    city: z.string().max(100).optional(),
    state: z.string().max(100).optional(),
    postalCode: z.string().max(20).optional(),
    mobile: z.string().max(30).optional(),
    isDefault: z.boolean().optional(),
});

export const UpdateProfileSchema = z.object({
    firstName: z.string().max(100).optional().nullable(),
    lastName: z.string().max(100).optional().nullable(),
    phone: z.string().max(50).optional().nullable(),
    shippingAddress: z.array(AddressItemSchema).optional().nullable(),
});

export const StaffMfaVerifyLoginSchema = z.object({
    mfaToken: z.string().min(32).max(128),
    code: z.string().trim().min(6).max(20),
}).strict();

export const StaffMfaEnableSchema = z.object({
    currentPassword: z.string().min(1, 'Current password is required'),
    code: z.string().trim().regex(/^\d{6}$/, 'Enter a 6-digit authenticator code'),
}).strict();

export const StaffMfaDisableSchema = z.object({
    currentPassword: z.string().min(1, 'Current password is required'),
    code: z.string().trim().min(6, 'Enter your authenticator or recovery code').max(20),
}).strict();


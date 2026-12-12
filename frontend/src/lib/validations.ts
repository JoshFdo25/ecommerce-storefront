import { z } from 'zod';

const NormalizedEmailSchema = z.string().trim().toLowerCase().email('Please enter a valid email address');

export const LoginSchema = z.object({
  email: NormalizedEmailSchema,
  password: z.string().min(1, 'Password is required'),
});

export const RegisterSchema = z.object({
  email: NormalizedEmailSchema,
  password: z.string()
    .min(8, 'Password must be at least 8 characters long')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[^a-zA-Z0-9]/, 'Password must contain at least one special character'),
  firstName: z.string().max(100, 'First name is too long').optional(),
  lastName: z.string().max(100, 'Last name is too long').optional(),
});

export const ForgotPasswordSchema = z.object({
  email: NormalizedEmailSchema,
});

export const ResetPasswordSchema = z.object({
  newPassword: z.string()
    .min(8, 'Password must be at least 8 characters long')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[^a-zA-Z0-9]/, 'Password must contain at least one special character'),
  confirmPassword: z.string()
}).refine((data) => data.newPassword === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

export const AcceptInviteSchema = z.object({
  firstName: z.string().min(1, 'First name is required').max(100, 'First name is too long'),
  lastName: z.string().min(1, 'Last name is required').max(100, 'Last name is too long'),
  password: z.string()
    .min(8, 'Password must be at least 8 characters long')
    .regex(/[a-z]/, 'Password must contain at least one lowercase letter')
    .regex(/[A-Z]/, 'Password must contain at least one uppercase letter')
    .regex(/[0-9]/, 'Password must contain at least one number')
    .regex(/[^a-zA-Z0-9]/, 'Password must contain at least one special character'),
  confirmPassword: z.string()
}).refine((data) => data.password === data.confirmPassword, {
  message: "Passwords don't match",
  path: ["confirmPassword"],
});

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
  role: z.enum(['admin', 'manager'], {
    message: 'Please select a valid role',
  }),
  permissions: z.array(z.string()).optional(),
});

export const StaffLoginSchema = z.object({
  email: NormalizedEmailSchema,
  password: z.string().min(1, 'Password is required'),
});

export type LoginFormData = z.infer<typeof LoginSchema>;
export type RegisterFormData = z.infer<typeof RegisterSchema>;
export type ForgotPasswordFormData = z.infer<typeof ForgotPasswordSchema>;
export type ResetPasswordFormData = z.infer<typeof ResetPasswordSchema>;
export type AcceptInviteFormData = z.infer<typeof AcceptInviteSchema>;
export type CreateInviteFormData = z.infer<typeof CreateInviteSchema>;
export type StaffLoginFormData = z.infer<typeof StaffLoginSchema>;

/**
 * Validates that a callbackUrl is a safe same-origin relative path.
 * Blocks protocol-relative URLs (`//evil.com`), backslash normalization (`/\evil.com`, `/foo\bar`),
 * and control characters that some browsers normalize into redirects.
 */
export function getSafeCallbackUrl(callbackUrl: string | null | undefined, fallback: string): string {
  if (!callbackUrl) return fallback;
  if (
    !callbackUrl.startsWith('/') ||
    callbackUrl.startsWith('//') ||
    callbackUrl.includes('\\') ||
    /[\u0000-\u001f\u007f]/.test(callbackUrl)
  ) {
    return fallback;
  }
  return callbackUrl;
}


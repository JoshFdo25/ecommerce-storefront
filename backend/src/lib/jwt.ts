import crypto from 'crypto';
import jwt from 'jsonwebtoken';

export const JWT_ALGORITHM = 'HS256' as const;
export const JWT_ISSUER = 'acme-store-api';
export const CUSTOMER_JWT_AUDIENCE = 'storefront-customer';
export const STAFF_JWT_AUDIENCE = 'storefront-staff';
export const ACCESS_TOKEN_MAX_TTL = 15 * 60; // 15 minutes

const MIN_SECRET_LENGTH = 32;

export interface CustomerAccessTokenPayload {
    id: string;
    sub: string;
    type: 'customer';
    email?: string;
    jti: string;
    iatMs: number;
    iat?: number;
    exp?: number;
    iss?: string;
    aud?: string;
}

export interface StaffAccessTokenPayload {
    id: string;
    sub: string;
    type: 'staff';
    role: 'manager' | 'admin';
    email?: string;
    permissions: string[];
    jti: string;
    iatMs: number;
    iat?: number;
    exp?: number;
    iss?: string;
    aud?: string;
}

export function getCustomerJwtSecret(): string {
    const secret = process.env.CUSTOMER_JWT_SECRET?.trim() || (
        process.env.NODE_ENV !== 'production' ? process.env.JWT_SECRET?.trim() : undefined
    );
    if (!secret) {
        throw new Error('CUSTOMER_JWT_SECRET environment variable is required');
    }
    return secret;
}

export function getStaffJwtSecret(): string {
    const secret = process.env.STAFF_JWT_SECRET?.trim() || (
        process.env.NODE_ENV !== 'production' ? process.env.JWT_SECRET?.trim() : undefined
    );
    if (!secret) {
        throw new Error('STAFF_JWT_SECRET environment variable is required');
    }
    return secret;
}

/**
 * Startup validation guard ensuring customer and staff JWT secrets are present,
 * distinct, and have sufficient entropy before accepting traffic.
 */
export function assertJwtSecretsConfigured(): void {
    const customerSecret = getCustomerJwtSecret();
    const staffSecret = getStaffJwtSecret();
    const isProd = process.env.NODE_ENV === 'production';

    if (customerSecret === staffSecret) {
        const msg = 'CUSTOMER_JWT_SECRET and STAFF_JWT_SECRET must be distinct secrets';
        if (isProd) {
            throw new Error(`FATAL: ${msg}`);
        }
        console.warn(`[SECURITY WARNING] ${msg}`);
    }

    if (customerSecret.length < MIN_SECRET_LENGTH || staffSecret.length < MIN_SECRET_LENGTH) {
        const msg = `JWT secrets must be at least ${MIN_SECRET_LENGTH} characters long`;
        if (isProd) {
            throw new Error(`FATAL: ${msg}`);
        }
        console.warn(`[SECURITY WARNING] ${msg}`);
    }
}

export function signCustomerAccessToken(
    customer: { id: string; email?: string },
    expiresInSeconds: number = ACCESS_TOKEN_MAX_TTL
): string {
    return jwt.sign(
        {
            id: customer.id,
            sub: customer.id,
            type: 'customer',
            email: customer.email,
            jti: crypto.randomUUID(),
            iatMs: Date.now(),
        },
        getCustomerJwtSecret(),
        {
            algorithm: JWT_ALGORITHM,
            issuer: JWT_ISSUER,
            audience: CUSTOMER_JWT_AUDIENCE,
            expiresIn: Math.max(1, Math.floor(expiresInSeconds)),
        }
    );
}

export function signStaffAccessToken(
    staff: { id: string; email?: string; role: string; permissions?: string[] },
    expiresInSeconds: number = ACCESS_TOKEN_MAX_TTL
): string {
    return jwt.sign(
        {
            id: staff.id,
            sub: staff.id,
            type: 'staff',
            role: staff.role,
            email: staff.email,
            permissions: Array.isArray(staff.permissions) ? staff.permissions : [],
            jti: crypto.randomUUID(),
            iatMs: Date.now(),
        },
        getStaffJwtSecret(),
        {
            algorithm: JWT_ALGORITHM,
            issuer: JWT_ISSUER,
            audience: STAFF_JWT_AUDIENCE,
            expiresIn: Math.max(1, Math.floor(expiresInSeconds)),
        }
    );
}

export function verifyCustomerAccessToken(token: string): CustomerAccessTokenPayload {
    return jwt.verify(token, getCustomerJwtSecret(), {
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: CUSTOMER_JWT_AUDIENCE,
    }) as CustomerAccessTokenPayload;
}

export function verifyStaffAccessToken(token: string): StaffAccessTokenPayload {
    return jwt.verify(token, getStaffJwtSecret(), {
        algorithms: [JWT_ALGORITHM],
        issuer: JWT_ISSUER,
        audience: STAFF_JWT_AUDIENCE,
    }) as StaffAccessTokenPayload;
}

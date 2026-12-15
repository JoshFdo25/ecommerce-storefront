import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const JWT_ISSUER = 'acme-store-api';
const CUSTOMER_JWT_AUDIENCE = 'storefront-customer';
const STAFF_JWT_AUDIENCE = 'storefront-staff';
const REFRESH_TOKEN_HEX_REGEX = /^[0-9a-f]{80}$/i;

function hasValidRefreshFormat(token: string | undefined): boolean {
  return !!token && REFRESH_TOKEN_HEX_REGEX.test(token);
}

const cachedCryptoKeys = new Map<string, CryptoKey>();

function base64UrlToBytes(base64Url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (base64.length % 4)) % 4;
  const padded = base64 + '='.repeat(padLength);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeBase64UrlJson(base64Url: string): any {
  const bytes = base64UrlToBytes(base64Url);
  return JSON.parse(textDecoder.decode(bytes));
}

async function getHmacVerifyKey(secret: string): Promise<CryptoKey> {
  const existing = cachedCryptoKeys.get(secret);
  if (existing) return existing;

  const key = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify']
  );
  cachedCryptoKeys.set(secret, key);
  return key;
}

interface VerifiedJwt {
  payload: any;
  expired: boolean;
}

type TokenDomain = 'customer' | 'staff';

function getDomainSecret(domain: TokenDomain): string | undefined {
  const isProd = process.env.NODE_ENV === 'production';
  if (domain === 'staff') {
    return process.env.STAFF_JWT_SECRET?.trim() || (!isProd ? process.env.JWT_SECRET?.trim() : undefined);
  }
  return process.env.CUSTOMER_JWT_SECRET?.trim() || (!isProd ? process.env.JWT_SECRET?.trim() : undefined);
}

/**
 * Cryptographically verifies an HS256 JWT using Web Crypto API (Edge & Node compatible).
 * Uses domain-isolated secrets (CUSTOMER_JWT_SECRET vs STAFF_JWT_SECRET) and pins
 * alg=HS256, iss, aud, and type claims to prevent cross-domain token confusion.
 */
async function verifyJwt(token: string | undefined, domain: TokenDomain): Promise<VerifiedJwt | null> {
  const secret = getDomainSecret(domain);
  if (!token || !secret) return null;

  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [headerB64, payloadB64, signatureB64] = parts;
    const header = decodeBase64UrlJson(headerB64);

    // Pin HS256 to prevent alg:none and algorithm-confusion attacks
    if (!header || header.alg !== 'HS256') return null;

    const key = await getHmacVerifyKey(secret);
    const signatureBytes = base64UrlToBytes(signatureB64);
    const signingInput = textEncoder.encode(`${headerB64}.${payloadB64}`);

    const isValid = await crypto.subtle.verify(
      'HMAC',
      key,
      signatureBytes,
      signingInput
    );

    if (!isValid) return null;

    const payload = decodeBase64UrlJson(payloadB64);
    if (!payload || typeof payload !== 'object') return null;

    const expectedAud = domain === 'staff' ? STAFF_JWT_AUDIENCE : CUSTOMER_JWT_AUDIENCE;
    if (payload.iss !== JWT_ISSUER || payload.aud !== expectedAud || payload.type !== domain) {
      return null;
    }

    const expired =
      typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now();

    return { payload, expired };
  } catch {
    return null;
  }
}

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const search = request.nextUrl.search;

  // 1. Backward-Compatibility 308 Permanent Redirects (Legacy -> Staff)
  if (path === '/admin/login' || path === '/admin/login/') {
    return NextResponse.redirect(new URL(`/staff/login${search}`, request.url), 308);
  }

  if (path === '/admin/forgot-password' || path === '/admin/forgot-password/') {
    return NextResponse.redirect(new URL(`/staff/forgot-password${search}`, request.url), 308);
  }

  if (path === '/admin/reset-password' || path === '/admin/reset-password/') {
    return NextResponse.redirect(new URL(`/staff/reset-password${search}`, request.url), 308);
  }

  if (path === '/admin' || path === '/admin/') {
    return NextResponse.redirect(new URL(`/staff/login${search}`, request.url), 308);
  }

  if (path.startsWith('/invite/')) {
    const newPath = path.replace('/invite/', '/staff/invite/');
    return NextResponse.redirect(new URL(`${newPath}${search}`, request.url), 308);
  }

  if (path === '/dashboard' || path.startsWith('/dashboard/')) {
    let newPath = '/staff';
    if (path === '/dashboard/staff' || path.startsWith('/dashboard/staff/')) {
      newPath = path.replace('/dashboard/staff', '/staff/members');
    } else if (path !== '/dashboard' && path !== '/dashboard/') {
      newPath = path.replace('/dashboard', '/staff');
    }
    return NextResponse.redirect(new URL(`${newPath}${search}`, request.url), 308);
  }

  // 2. Route Definitions
  const isProfileRoute = path.startsWith('/profile');
  const isStaffPortalRoute =
    path.startsWith('/staff') &&
    !path.startsWith('/staff/login') &&
    !path.startsWith('/staff/forgot-password') &&
    !path.startsWith('/staff/reset-password') &&
    !path.startsWith('/staff/invite');
  const isStaffLoginRoute = path === '/staff/login';
  const isCustomerLoginRoute = path === '/login';

  const staffToken = request.cookies.get('storefront_staff_token')?.value;
  const staffRefreshToken = request.cookies.get('staff_refresh_token')?.value;
  const hasValidStaffRefresh = hasValidRefreshFormat(staffRefreshToken);

  const customerToken = request.cookies.get('storefront_customer_token')?.value;
  const customerRefreshToken = request.cookies.get('customer_refresh_token')?.value;
  const hasValidCustomerRefresh = hasValidRefreshFormat(customerRefreshToken);

  // 3. Staff Portal Routes (Strictly Staff — cryptographically verified with STAFF_JWT_SECRET)
  if (isStaffPortalRoute) {
    if (!staffToken && !hasValidStaffRefresh) {
      const url = new URL('/staff/login', request.url);
      url.searchParams.set('callbackUrl', encodeURI(path));
      const res = NextResponse.redirect(url);
      if (staffRefreshToken) {
        res.cookies.delete('staff_refresh_token');
      }
      return res;
    }

    if (!staffToken && hasValidStaffRefresh) {
      return NextResponse.next();
    }

    const verified = await verifyJwt(staffToken, 'staff');
    if (
      !verified ||
      !['manager', 'admin'].includes(verified.payload.role)
    ) {
      const url = new URL('/staff/login', request.url);
      url.searchParams.set('callbackUrl', encodeURI(path));
      const res = NextResponse.redirect(url);
      if (!verified) {
        res.cookies.delete('storefront_staff_token');
      }
      return res;
    }

    if (verified.expired) {
      if (hasValidStaffRefresh) {
        return NextResponse.next();
      }
      const url = new URL('/staff/login', request.url);
      url.searchParams.set('callbackUrl', encodeURI(path));
      const res = NextResponse.redirect(url);
      res.cookies.delete('storefront_staff_token');
      if (staffRefreshToken) {
        res.cookies.delete('staff_refresh_token');
      }
      return res;
    }

    // Role & Granular Permission Checks (from cryptographically verified payload)
    const role = verified.payload.role;
    const permissions: string[] = Array.isArray(verified.payload.permissions)
      ? verified.payload.permissions
      : [];

    if (role !== 'admin') {
      // 1. Members / Team management & Audit Logs are Strictly Admin
      if (
        path === '/staff/members' ||
        path.startsWith('/staff/members/') ||
        path === '/staff/audit-logs' ||
        path.startsWith('/staff/audit-logs/')
      ) {
        return NextResponse.redirect(new URL('/staff?denied=true', request.url));
      }

      // 2. Add or Edit Product requires catalog:write
      if (
        path === '/staff/products/new' ||
        (path.startsWith('/staff/products/') && path !== '/staff/products')
      ) {
        if (!permissions.includes('catalog:write')) {
          return NextResponse.redirect(new URL('/staff/products?denied=true', request.url));
        }
      }

      // 3. Products list requires catalog:read
      if (path === '/staff/products') {
        if (!permissions.includes('catalog:read')) {
          return NextResponse.redirect(new URL('/staff?denied=true', request.url));
        }
      }

      // 4. Categories requires catalog:read
      if (path === '/staff/categories' || path.startsWith('/staff/categories/')) {
        if (!permissions.includes('catalog:read')) {
          return NextResponse.redirect(new URL('/staff?denied=true', request.url));
        }
      }

      // 5. Orders requires orders:read
      if (path === '/staff/orders' || path.startsWith('/staff/orders/')) {
        if (!permissions.includes('orders:read')) {
          return NextResponse.redirect(new URL('/staff?denied=true', request.url));
        }
      }

      // 6. Customers requires customers:read
      if (path === '/staff/customers' || path.startsWith('/staff/customers/')) {
        if (!permissions.includes('customers:read')) {
          return NextResponse.redirect(new URL('/staff?denied=true', request.url));
        }
      }
    }

    return NextResponse.next();
  }

  // 4. Profile Routes (Strictly Customer — cryptographically verified with CUSTOMER_JWT_SECRET)
  if (isProfileRoute) {
    // If authenticated with a valid staff session, redirect away from customer profile to staff portal
    if (staffToken) {
      const verifiedStaff = await verifyJwt(staffToken, 'staff');
      if (verifiedStaff && !verifiedStaff.expired) {
        return NextResponse.redirect(new URL('/staff', request.url));
      }
    } else if (hasValidStaffRefresh && !customerToken && !hasValidCustomerRefresh) {
      return NextResponse.redirect(new URL('/staff', request.url));
    }

    if (!customerToken && !hasValidCustomerRefresh) {
      const url = new URL('/login', request.url);
      url.searchParams.set('callbackUrl', encodeURI(path));
      const res = NextResponse.redirect(url);
      if (customerRefreshToken) {
        res.cookies.delete('customer_refresh_token');
      }
      return res;
    }

    if (!customerToken && hasValidCustomerRefresh) {
      return NextResponse.next();
    }

    const verified = await verifyJwt(customerToken, 'customer');
    if (!verified) {
      const url = new URL('/login', request.url);
      url.searchParams.set('callbackUrl', encodeURI(path));
      const res = NextResponse.redirect(url);
      res.cookies.delete('storefront_customer_token');
      return res;
    }

    if (verified.expired) {
      if (hasValidCustomerRefresh) {
        return NextResponse.next();
      }
      const url = new URL('/login', request.url);
      url.searchParams.set('callbackUrl', encodeURI(path));
      const res = NextResponse.redirect(url);
      res.cookies.delete('storefront_customer_token');
      if (customerRefreshToken) {
        res.cookies.delete('customer_refresh_token');
      }
      return res;
    }

    return NextResponse.next();
  }

  // 5. Staff Login Fast-Forward
  // Only fast-forward if a cryptographically valid, unexpired staff access token is present
  if (isStaffLoginRoute && staffToken) {
    const verified = await verifyJwt(staffToken, 'staff');
    if (
      verified &&
      !verified.expired &&
      ['manager', 'admin'].includes(verified.payload.role)
    ) {
      return NextResponse.redirect(new URL('/staff', request.url));
    }
  }

  // 6. Customer Login Fast-Forward
  // Only fast-forward if a cryptographically valid, unexpired customer access token is present
  if (isCustomerLoginRoute && customerToken) {
    const verified = await verifyJwt(customerToken, 'customer');
    if (verified && !verified.expired) {
      return NextResponse.redirect(new URL('/profile', request.url));
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
};

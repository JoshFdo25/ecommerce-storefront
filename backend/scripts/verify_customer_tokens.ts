import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { db } from '../src/db';
import { customers } from '../src/db/schema';
import { eq } from 'drizzle-orm';
import { redisClient } from '../src/lib/redis';

import {
  getCustomerJwtSecret,
  getStaffJwtSecret,
  JWT_ALGORITHM,
  JWT_ISSUER,
  CUSTOMER_JWT_AUDIENCE,
  STAFF_JWT_AUDIENCE,
} from '../src/lib/jwt';

const BACKEND_URL = 'http://localhost:5000';
const CUSTOMER_SECRET = getCustomerJwtSecret();
const STAFF_SECRET = getStaffJwtSecret();

const signCustomerTestToken = (payload: Record<string, any>, expiresIn: string | number = '15m') =>
  jwt.sign(payload, CUSTOMER_SECRET, {
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    audience: CUSTOMER_JWT_AUDIENCE,
    expiresIn: expiresIn as any,
  });

const signStaffTestToken = (payload: Record<string, any>, expiresIn: string | number = '15m') =>
  jwt.sign(payload, STAFF_SECRET, {
    algorithm: JWT_ALGORITHM,
    issuer: JWT_ISSUER,
    audience: STAFF_JWT_AUDIENCE,
    expiresIn: expiresIn as any,
  });

interface TestResult {
  name: string;
  passed: boolean;
  details: string;
}

const results: TestResult[] = [];

function record(name: string, passed: boolean, details: string) {
  results.push({ name, passed, details });
  const status = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`${status} - ${name}\n       Details: ${details}`);
}

async function runVerification() {
  console.log('\n============================================================');
  console.log('  CUSTOMER AUTHENTICATED TOKEN SYSTEM VERIFICATION SUITE');
  console.log('============================================================\n');

  // Find a test customer
  const [customer] = await db
    .select({ id: customers.id, email: customers.email, isActive: customers.isActive })
    .from(customers)
    .where(eq(customers.isActive, true))
    .limit(1);

  if (!customer) {
    console.error('❌ No active customer found in database to run token tests.');
    process.exit(1);
  }

  console.log(`Using Test Customer: ${customer.email} (ID: ${customer.id})\n`);

  // -------------------------------------------------------------
  // TEST 1: Unauthenticated request to customer-only endpoint (/api/v1/profile)
  // -------------------------------------------------------------
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/profile`, {
      headers: { 'Accept': 'application/json' },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && body.error?.includes('Customer authentication required')) {
      record('1. Unauthenticated Request Rejection', true, `Blocked with 401: "${body.error}"`);
    } else {
      record('1. Unauthenticated Request Rejection', false, `Expected 401, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('1. Unauthenticated Request Rejection', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 2: Tampered / Corrupted Token
  // -------------------------------------------------------------
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/profile`, {
      headers: {
        'Authorization': 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.corrupted.payload',
        'Accept': 'application/json'
      },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && body.error?.includes('Invalid or expired customer token')) {
      record('2. Tampered Token Rejection', true, `Blocked with 401: "${body.error}"`);
    } else {
      record('2. Tampered Token Rejection', false, `Expected 401, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('2. Tampered Token Rejection', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 3: Strict Role Separation (Staff token presented on customer route)
  // -------------------------------------------------------------
  try {
    const staffToken = signStaffTestToken(
      { id: 'fake-staff-id', sub: 'fake-staff-id', type: 'staff', role: 'admin', email: 'admin@store.com' }
    );
    const res = await fetch(`${BACKEND_URL}/api/v1/profile`, {
      headers: {
        'Authorization': `Bearer ${staffToken}`,
        'Accept': 'application/json'
      },
    });
    const body = await res.json().catch(() => ({}));
    if ((res.status === 401 || res.status === 403) && body.error) {
      record('3. Strict Role Separation (Staff $\\rightarrow$ Customer)', true, `Blocked with ${res.status} (isolated JWT secret & aud): "${body.error}"`);
    } else {
      record('3. Strict Role Separation (Staff $\\rightarrow$ Customer)', false, `Expected 401/403, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('3. Strict Role Separation (Staff $\\rightarrow$ Customer)', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 4: Expired Access Token
  // -------------------------------------------------------------
  try {
    const expiredToken = signCustomerTestToken(
      { id: customer.id, sub: customer.id, type: 'customer', email: customer.email },
      -10
    );
    const res = await fetch(`${BACKEND_URL}/api/v1/profile`, {
      headers: {
        'Authorization': `Bearer ${expiredToken}`,
        'Accept': 'application/json'
      },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && body.error?.includes('Invalid or expired customer token')) {
      record('4. Expired Access Token Rejection', true, `Correctly rejected expired token with 401`);
    } else {
      record('4. Expired Access Token Rejection', false, `Expected 401, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('4. Expired Access Token Rejection', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 5: Legitimate Customer Access Token Acceptance
  // -------------------------------------------------------------
  const validCustomerToken = signCustomerTestToken(
    { id: customer.id, sub: customer.id, type: 'customer', email: customer.email }
  );

  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/profile`, {
      headers: {
        'Authorization': `Bearer ${validCustomerToken}`,
        'Accept': 'application/json'
      },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 200 && (body.email === customer.email || body.id === customer.id)) {
      record('5. Valid Customer Access Token Acceptance', true, `Accepted 200 OK. Profile email: ${body.email}`);
    } else {
      record('5. Valid Customer Access Token Acceptance', false, `Expected 200, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('5. Valid Customer Access Token Acceptance', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 6: Cookie-based Authentication (storefront_customer_token)
  // -------------------------------------------------------------
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/profile`, {
      headers: {
        'Cookie': `storefront_customer_token=${validCustomerToken}`,
        'Accept': 'application/json'
      },
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 200 && (body.email === customer.email || body.id === customer.id)) {
      record('6. HttpOnly Cookie Authentication', true, `Authenticated via storefront_customer_token cookie with 200 OK`);
    } else {
      record('6. HttpOnly Cookie Authentication', false, `Expected 200, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('6. HttpOnly Cookie Authentication', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 7: Refresh Token Generation, Redis Storage & Token Rotation (/api/v1/auth/refresh)
  // -------------------------------------------------------------
  const rawRefreshToken = crypto.randomBytes(40).toString('hex');
  const hashedRefreshToken = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
  await redisClient.set(`customer_refresh:${hashedRefreshToken}`, customer.id, 'EX', 1209600);

  let newAccessToken = '';
  let rotatedRefreshToken = '';

  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cookie': `customer_refresh_token=${rawRefreshToken}`,
        'X-Token-Transport': 'body',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ refreshToken: rawRefreshToken })
    });
    const body = await res.json().catch(() => ({}));
    const setCookieHeaders = res.headers.get('set-cookie') || '';

    if (res.status === 200 && body.accessToken && body.refreshToken) {
      newAccessToken = body.accessToken;
      rotatedRefreshToken = body.refreshToken;

      // Verify old refresh token is removed from customer_refresh key
      const oldCheck = await redisClient.get(`customer_refresh:${hashedRefreshToken}`);
      // Verify new refresh token is active in Redis
      const newHash = crypto.createHash('sha256').update(rotatedRefreshToken).digest('hex');
      const newCheck = await redisClient.get(`customer_refresh:${newHash}`);

      const cookiesContainCustomerToken = setCookieHeaders.includes('storefront_customer_token');
      const cookiesContainRefreshToken = setCookieHeaders.includes('customer_refresh_token');

      if (oldCheck === null && newCheck === customer.id && cookiesContainCustomerToken && cookiesContainRefreshToken) {
        record('7. Refresh Token Rotation & Cookie Update', true, `Rotated successfully. Old token revoked, new token stored in Redis, HttpOnly cookies updated.`);
      } else {
        record('7. Refresh Token Rotation & Cookie Update', false, `Rotation anomaly: old=${oldCheck}, new=${newCheck}, cookies=${setCookieHeaders}`);
      }
    } else {
      record('7. Refresh Token Rotation & Cookie Update', false, `Expected 200 with tokens, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('7. Refresh Token Rotation & Cookie Update', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 8: Multi-Tab Concurrency Window (30s grace window on rotated tokens)
  // -------------------------------------------------------------
  try {
    // Replay the OLD refresh token immediately
    const res = await fetch(`${BACKEND_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cookie': `customer_refresh_token=${rawRefreshToken}`,
        'X-Token-Transport': 'body',
        'Accept': 'application/json'
      },
      body: JSON.stringify({ refreshToken: rawRefreshToken })
    });
    const body = await res.json().catch(() => ({}));

    if (res.status === 200 && body.accessToken === newAccessToken) {
      record('8. Multi-Tab Concurrency Grace Window', true, `Replayed old token within 30s successfully returned cached rotated tokens (prevents multi-tab race conditions)`);
    } else {
      record('8. Multi-Tab Concurrency Grace Window', false, `Expected 200 with cached rotation, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('8. Multi-Tab Concurrency Grace Window', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 9: Seamless Access Token Expiry Fallback in optionalCustomerAuth (/api/v1/cart)
  // -------------------------------------------------------------
  try {
    const expiredToken = signCustomerTestToken(
      { id: customer.id, sub: customer.id, type: 'customer', email: customer.email },
      -10
    );

    // Call /api/v1/cart with expired access token BUT valid rotated refresh token
    const res = await fetch(`${BACKEND_URL}/api/v1/cart`, {
      headers: {
        'Cookie': `storefront_customer_token=${expiredToken}; customer_refresh_token=${rotatedRefreshToken}`,
        'Accept': 'application/json'
      }
    });

    const setCookieHeaders = res.headers.get('set-cookie') || '';
    if (res.status === 200 && setCookieHeaders.includes('storefront_customer_token') && setCookieHeaders.includes('customer_refresh_token')) {
      record('9. Transparent Token Refresh in optionalCustomerAuth', true, `Transparently re-authenticated customer and rotated both access and refresh cookies`);
    } else {
      record('9. Transparent Token Refresh in optionalCustomerAuth', false, `Expected 200 with rotated cookies, got ${res.status}. Cookies: ${setCookieHeaders}`);
    }
  } catch (err: any) {
    record('9. Transparent Token Refresh in optionalCustomerAuth', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 10: Customer Logout (/api/v1/auth/logout)
  // -------------------------------------------------------------
  try {
    const res = await fetch(`${BACKEND_URL}/api/v1/auth/logout`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${newAccessToken}`,
        'Cookie': `storefront_customer_token=${newAccessToken}; customer_refresh_token=${rotatedRefreshToken}`,
        'Accept': 'application/json'
      }
    });
    const body = await res.json().catch(() => ({}));
    const setCookieHeaders = res.headers.get('set-cookie') || '';

    const newHash = crypto.createHash('sha256').update(rotatedRefreshToken).digest('hex');
    const redisCheck = await redisClient.get(`customer_refresh:${newHash}`);

    if (res.status === 200 && redisCheck === null && setCookieHeaders.includes('storefront_customer_token=;')) {
      record('10. Customer Logout & Redis Token Invalidation', true, `Logout successful. Refresh token deleted from Redis and client cookies cleared.`);
    } else {
      record('10. Customer Logout & Redis Token Invalidation', false, `Expected 200 and cleared token, got ${res.status}. Redis check: ${redisCheck}`);
    }
  } catch (err: any) {
    record('10. Customer Logout & Redis Token Invalidation', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 11: Post-Logout Replay Rejection
  // -------------------------------------------------------------
  try {
    // Attempt to refresh using the revoked token after the grace window expires (delete grace key first)
    const oldHash = crypto.createHash('sha256').update(rawRefreshToken).digest('hex');
    await redisClient.del(`customer_rotated:${oldHash}`);

    const res = await fetch(`${BACKEND_URL}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Cookie': `customer_refresh_token=${rotatedRefreshToken}`,
        'Accept': 'application/json'
      },
      body: JSON.stringify({ refreshToken: rotatedRefreshToken })
    });
    const body = await res.json().catch(() => ({}));

    if (res.status === 401 && body.error?.includes('Invalid or expired refresh token')) {
      record('11. Post-Logout Replay Rejection', true, `Revoked refresh token was rejected with 401: "${body.error}"`);
    } else {
      record('11. Post-Logout Replay Rejection', false, `Expected 401, got ${res.status}: ${JSON.stringify(body)}`);
    }
  } catch (err: any) {
    record('11. Post-Logout Replay Rejection', false, `Fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 12: Frontend Route Protection (Unauthenticated /profile)
  // -------------------------------------------------------------
  const FRONTEND_URL = 'http://localhost:3000';
  try {
    const res = await fetch(`${FRONTEND_URL}/profile`, {
      redirect: 'manual',
    });
    const location = res.headers.get('location') || '';
    if ((res.status === 307 || res.status === 308 || res.status === 302) && location.includes('/login')) {
      record('12. Frontend Route Guard (Unauthenticated /profile)', true, `Redirected to ${location} (HTTP ${res.status})`);
    } else {
      record('12. Frontend Route Guard (Unauthenticated /profile)', false, `Expected redirect to /login, got ${res.status} location: ${location}`);
    }
  } catch (err: any) {
    record('12. Frontend Route Guard (Unauthenticated /profile)', false, `Frontend fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 13: Frontend Fast-Forward (Customer visiting /login with active token)
  // -------------------------------------------------------------
  try {
    const res = await fetch(`${FRONTEND_URL}/login`, {
      redirect: 'manual',
      headers: {
        'Cookie': `storefront_customer_token=${validCustomerToken}`
      }
    });
    const location = res.headers.get('location') || '';
    if ((res.status === 307 || res.status === 308 || res.status === 302) && location.includes('/profile')) {
      record('13. Frontend Fast-Forward (Active Customer $\\rightarrow$ /profile)', true, `Fast-forwarded to ${location} (HTTP ${res.status})`);
    } else {
      record('13. Frontend Fast-Forward (Active Customer $\\rightarrow$ /profile)', false, `Expected redirect to /profile, got ${res.status} location: ${location}`);
    }
  } catch (err: any) {
    record('13. Frontend Fast-Forward (Active Customer $\\rightarrow$ /profile)', false, `Frontend fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 14: Frontend Role Guard (Staff user visiting /profile)
  // -------------------------------------------------------------
  try {
    const staffToken = signStaffTestToken(
      { id: 'fake-staff-id', sub: 'fake-staff-id', type: 'staff', role: 'admin', email: 'admin@store.com' }
    );
    const res = await fetch(`${FRONTEND_URL}/profile`, {
      redirect: 'manual',
      headers: {
        'Cookie': `storefront_staff_token=${staffToken}`
      }
    });
    const location = res.headers.get('location') || '';
    if ((res.status === 307 || res.status === 308 || res.status === 302) && (location.includes('/staff') || location.includes('/dashboard'))) {
      record('14. Frontend Role Guard (Staff visiting /profile redirected to /staff)', true, `Redirected to ${location} (HTTP ${res.status})`);
    } else {
      record('14. Frontend Role Guard (Staff visiting /profile redirected to /staff)', false, `Expected redirect to /staff, got ${res.status} location: ${location}`);
    }
  } catch (err: any) {
    record('14. Frontend Role Guard (Staff visiting /profile redirected to /dashboard)', false, `Frontend fetch error: ${err.message}`);
  }

  // -------------------------------------------------------------
  // TEST 15: Frontend Authorized Access (Customer visiting /profile with active token)
  // -------------------------------------------------------------
  try {
    const res = await fetch(`${FRONTEND_URL}/profile`, {
      redirect: 'manual',
      headers: {
        'Cookie': `storefront_customer_token=${validCustomerToken}`
      }
    });
    if (res.status === 200) {
      record('15. Frontend Authorized Profile Page Delivery', true, `Delivered /profile page with HTTP 200 OK`);
    } else {
      record('15. Frontend Authorized Profile Page Delivery', false, `Expected 200 OK, got ${res.status}`);
    }
  } catch (err: any) {
    record('15. Frontend Authorized Profile Page Delivery', false, `Frontend fetch error: ${err.message}`);
  }

  console.log('\n============================================================');
  const allPassed = results.every(r => r.passed);
  console.log(`VERIFICATION SUMMARY: ${results.filter(r => r.passed).length} / ${results.length} PASSED`);
  if (allPassed) {
    console.log('🎉 ALL TESTS PASSED: Customer authenticated token system is working perfectly!');
  } else {
    console.log('⚠️ Some tests failed. Check details above.');
  }
  console.log('============================================================\n');

  process.exit(allPassed ? 0 : 1);
}

runVerification().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});

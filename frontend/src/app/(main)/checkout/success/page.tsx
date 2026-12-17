'use client';

import { useEffect, useState, useRef, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import { useCartStore } from '@/store/cart';
import { useAuthStore } from '@/store/auth';
import { useStaffAuthStore } from '@/store/staffAuth';
import { apiClient } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { CheckCircle, Clock, XCircle, AlertTriangle, Loader2, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp';

type VerificationState =
  | 'loading'
  | 'succeeded'
  | 'processing'
  | 'failed'
  | 'oversell_refunded'
  | 'unverified';

interface VerifiedOrderSummary {
  paymentIntentId: string;
  orderId: string | null;
  orderStatus: string | null;
  paymentStatus: string | null;
  totalAmount: number;
  currency: string;
  lastPaymentError: string | null;
}

const CHECKOUT_SUCCESS_STORAGE_KEY = 'acme_checkout_success_context';
const CHECKOUT_SUCCESS_TTL_MS = 30 * 60 * 1000;

interface StoredSuccessContext {
  paymentIntentId: string;
  clientSecret: string;
  redirectStatus: string;
  email: string;
  savedAt: number;
}

function clearStoredSuccessContext() {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(CHECKOUT_SUCCESS_STORAGE_KEY);
  } catch {
    // Ignore storage errors in private browsing modes
  }
}

export default function CheckoutSuccessPage() {
  return (
    <Suspense fallback={<div className="min-h-screen flex flex-col items-center justify-center"><Loader2 className="w-8 h-8 animate-spin text-primary" /></div>}>
      <CheckoutSuccessContent />
    </Suspense>
  );
}

function CheckoutSuccessContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const { fetchCart } = useCartStore();
  const { isAuthenticated, setAuth } = useAuthStore();

  // Capture Stripe redirect query params once on mount, persist to tab-scoped sessionStorage
  // so F5/Refresh survives URL scrubbing, then strip sensitive params from browser history (M3)
  const [checkoutCtx, setCheckoutCtx] = useState<{
    paymentIntentId: string;
    clientSecret: string;
    redirectStatus: string;
    email: string;
    resolved: boolean;
  }>({
    paymentIntentId: '',
    clientSecret: '',
    redirectStatus: '',
    email: '',
    resolved: false,
  });

  const { paymentIntentId, clientSecret, redirectStatus } = checkoutCtx;

  const [verificationState, setVerificationState] = useState<VerificationState>('loading');
  const [summary, setSummary] = useState<VerifiedOrderSummary | null>(null);

  // Post-purchase account creation state
  const [mode, setMode] = useState<'register' | 'login'>('register');
  const [step, setStep] = useState<1 | 2>(1);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [cfToken, setCfToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileInstance | null>(null);

  useEffect(() => {
    const urlPi = searchParams.get('payment_intent')?.trim() || '';
    const urlSecret = searchParams.get('payment_intent_client_secret')?.trim() || '';
    const urlStatus = searchParams.get('redirect_status')?.trim().toLowerCase() || '';
    const urlEmail = searchParams.get('email')?.trim() || '';

    if (urlPi) {
      const ctx: StoredSuccessContext = {
        paymentIntentId: urlPi,
        clientSecret: urlSecret,
        redirectStatus: urlStatus,
        email: urlEmail,
        savedAt: Date.now(),
      };
      try {
        window.sessionStorage.setItem(CHECKOUT_SUCCESS_STORAGE_KEY, JSON.stringify(ctx));
      } catch {
        // Ignore storage quota/privacy-mode errors
      }
      if (window.location.search) {
        window.history.replaceState(null, '', '/checkout/success');
      }
      setCheckoutCtx({
        paymentIntentId: urlPi,
        clientSecret: urlSecret,
        redirectStatus: urlStatus,
        email: urlEmail,
        resolved: true,
      });
      if (urlEmail) setEmail(urlEmail);
      return;
    }

    try {
      const raw = window.sessionStorage.getItem(CHECKOUT_SUCCESS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredSuccessContext>;
        const isFresh =
          typeof parsed.savedAt === 'number' && Date.now() - parsed.savedAt < CHECKOUT_SUCCESS_TTL_MS;
        if (isFresh && typeof parsed.paymentIntentId === 'string' && parsed.paymentIntentId.trim()) {
          const restoredEmail = typeof parsed.email === 'string' ? parsed.email.trim() : '';
          setCheckoutCtx({
            paymentIntentId: parsed.paymentIntentId.trim(),
            clientSecret: typeof parsed.clientSecret === 'string' ? parsed.clientSecret.trim() : '',
            redirectStatus:
              typeof parsed.redirectStatus === 'string' ? parsed.redirectStatus.trim().toLowerCase() : '',
            email: restoredEmail,
            resolved: true,
          });
          if (restoredEmail) setEmail(restoredEmail);
          return;
        }
        clearStoredSuccessContext();
      }
    } catch {
      clearStoredSuccessContext();
    }

    setCheckoutCtx((prev) => ({ ...prev, resolved: true }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!checkoutCtx.resolved) return;

    if (!paymentIntentId) {
      router.replace('/');
      return;
    }

    let cancelled = false;

    const verifyPaymentStatus = async () => {
      const maxAttempts = 5;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (cancelled) return;
        try {
          const res = await apiClient.get('/checkout/status', {
            params: {
              paymentIntentId,
              ...(clientSecret ? { clientSecret } : {}),
            },
          });

          if (cancelled) return;
          const data = res.data as {
            paymentIntentId: string;
            stripeStatus: string;
            orderId: string | null;
            orderStatus: string | null;
            paymentStatus: string | null;
            totalAmount: number;
            currency: string;
            lastPaymentError: string | null;
          };

          setSummary({
            paymentIntentId: data.paymentIntentId,
            orderId: data.orderId,
            orderStatus: data.orderStatus,
            paymentStatus: data.paymentStatus,
            totalAmount: data.totalAmount,
            currency: data.currency,
            lastPaymentError: data.lastPaymentError,
          });

          // Late-payment oversell automatic refund case (C1)
          if (data.paymentStatus === 'refund_required' || data.paymentStatus === 'refunded') {
            setVerificationState('oversell_refunded');
            await fetchCart();
            return;
          }

          if (data.stripeStatus === 'succeeded') {
            // Briefly wait for the Stripe webhook to commit fulfillment & server-side cart cleanup
            if (data.orderStatus === 'pending' && attempt < maxAttempts) {
              await new Promise((resolve) => setTimeout(resolve, 1500));
              continue;
            }
            setVerificationState('succeeded');
            // Sync cart from server (webhook cleared purchased items server-side)
            await fetchCart();
            return;
          }

          if (data.stripeStatus === 'processing') {
            setVerificationState('processing');
            await fetchCart();
            return;
          }

          // requires_payment_method / canceled / failed 3DS redirect — preserve cart!
          if (
            data.stripeStatus === 'requires_payment_method' ||
            data.stripeStatus === 'canceled' ||
            redirectStatus === 'failed'
          ) {
            setVerificationState('failed');
            return;
          }

          // Unexpected intermediate status (e.g. requires_action)
          setVerificationState('failed');
          return;
        } catch (error: any) {
          if (cancelled) return;
          const httpStatus = error?.response?.status;
          if (httpStatus === 400 || httpStatus === 403 || httpStatus === 404) {
            setVerificationState('unverified');
            return;
          }
          if (attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            continue;
          }
          setVerificationState('unverified');
          return;
        }
      }
    };

    verifyPaymentStatus();

    return () => {
      cancelled = true;
    };
  }, [checkoutCtx.resolved, paymentIntentId, clientSecret, redirectStatus, router, fetchCart]);

  const navigateAway = (href: string) => {
    clearStoredSuccessContext();
    router.push(href);
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return toast.error('Email and password are required');
    if (!cfToken) return toast.error('Please complete the security check');

    setIsRegistering(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      await apiClient.post('/auth/register', { email: normalizedEmail, password, cfToken });
      setEmail(normalizedEmail);
      toast.success('Verification code sent to your email!');
      setStep(2);
    } catch (error: any) {
      setCfToken(null);
      turnstileRef.current?.reset();
      if (error.response?.status === 409) {
        setMode('login');
        toast.info('An account with this email exists. Please log in to link your order.');
      } else {
        toast.error('Registration failed', {
          description: error.response?.data?.error || 'Please try again.'
        });
      }
    } finally {
      setIsRegistering(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return toast.error('Email and password are required');
    if (!cfToken) return toast.error('Please complete the security check');

    setIsRegistering(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const guestSessionId = useCartStore.getState().getGuestSessionId();
      const res = await apiClient.post('/auth/login', {
        email: normalizedEmail,
        password,
        paymentIntentId,
        ...(guestSessionId ? { guestSessionId } : {}),
        cfToken
      });
      clearStoredSuccessContext();
      useStaffAuthStore.getState().setStaff(null);
      setAuth(res.data.user);
      toast.success('Successfully logged in and linked order!');
      setTimeout(() => { window.location.href = '/profile'; }, 1500);
    } catch (error: any) {
      setCfToken(null);
      turnstileRef.current?.reset();
      toast.error('Login failed', {
        description: error.response?.data?.error || 'Invalid credentials'
      });
    } finally {
      setIsRegistering(false);
    }
  };

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (otp.length !== 6) return toast.error('Please enter the 6-digit code');

    setIsRegistering(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const guestSessionId = useCartStore.getState().getGuestSessionId();
      const res = await apiClient.post('/auth/verify-email', {
        email: normalizedEmail,
        otp,
        paymentIntentId,
        ...(guestSessionId ? { guestSessionId } : {}),
      });
      clearStoredSuccessContext();
      useStaffAuthStore.getState().setStaff(null);
      setAuth(res.data.user);
      toast.success('Account created successfully!');
      setTimeout(() => { window.location.href = '/profile'; }, 1500);
    } catch (error: any) {
      toast.error('Verification failed', {
        description: error.response?.data?.error || 'Invalid code'
      });
    } finally {
      setIsRegistering(false);
    }
  };

  if (verificationState === 'loading') {
    return (
      <div className="container mx-auto px-4 py-32 flex flex-col items-center justify-center min-h-[60vh]">
        <Loader2 className="w-12 h-12 animate-spin text-primary mb-4" />
        <p className="text-xl font-medium text-neutral-500">Verifying your payment with Stripe...</p>
      </div>
    );
  }

  if (verificationState === 'failed') {
    return (
      <div className="container mx-auto px-4 py-24 max-w-xl text-center min-h-[60vh]">
        <div className="w-24 h-24 bg-red-100 rounded-full flex items-center justify-center text-red-600 mx-auto mb-6">
          <XCircle className="w-12 h-12" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-neutral-900 mb-3">Payment Not Completed</h1>
        <p className="text-neutral-600 mb-4">
          {summary?.lastPaymentError || 'Your payment could not be completed or authentication was cancelled. Your card has not been charged and your cart items have been preserved.'}
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center mt-8">
          <Button onClick={() => navigateAway('/checkout')} size="lg">
            Return to Checkout
          </Button>
          <Button variant="outline" onClick={() => navigateAway('/')} size="lg">
            Continue Shopping
          </Button>
        </div>
      </div>
    );
  }

  if (verificationState === 'oversell_refunded') {
    return (
      <div className="container mx-auto px-4 py-24 max-w-xl text-center min-h-[60vh]">
        <div className="w-24 h-24 bg-amber-100 rounded-full flex items-center justify-center text-amber-600 mx-auto mb-6">
          <AlertTriangle className="w-12 h-12" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-neutral-900 mb-3">Reservation Expired — Refund Initiated</h1>
        <p className="text-neutral-600 mb-4">
          Your checkout hold expired before payment completed and an item sold out. We have automatically initiated a full refund of{' '}
          <strong>{summary ? formatCurrency(summary.totalAmount, summary.currency) : 'your payment'}</strong> to your original payment method.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center mt-8">
          <Button onClick={() => navigateAway('/')} size="lg">
            Browse Storefront
          </Button>
        </div>
      </div>
    );
  }

  if (verificationState === 'unverified') {
    return (
      <div className="container mx-auto px-4 py-24 max-w-xl text-center min-h-[60vh]">
        <div className="w-24 h-24 bg-neutral-100 rounded-full flex items-center justify-center text-neutral-600 mx-auto mb-6">
          <AlertTriangle className="w-12 h-12" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-neutral-900 mb-3">Unable to Verify Payment</h1>
        <p className="text-neutral-600 mb-8">
          We couldn&apos;t confirm this payment session from the current link. If you completed a purchase, please check your email or Order History in your profile.
        </p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          {isAuthenticated ? (
            <Button onClick={() => navigateAway('/profile')} size="lg">
              Check Order History
            </Button>
          ) : (
            <Button onClick={() => navigateAway('/')} size="lg">
              Return to Store
            </Button>
          )}
        </div>
      </div>
    );
  }

  const isProcessingAsync = verificationState === 'processing';

  return (
    <div className="container mx-auto px-4 py-16 max-w-4xl min-h-[70vh]">
      <div className="flex flex-col items-center text-center space-y-6 mb-16">
        <div className={`w-24 h-24 rounded-full flex items-center justify-center mb-2 ${isProcessingAsync ? 'bg-blue-100 text-blue-600' : 'bg-green-100 text-green-600'}`}>
          {isProcessingAsync ? <Clock className="w-12 h-12" /> : <CheckCircle className="w-12 h-12" />}
        </div>
        <h1 className="text-4xl font-bold tracking-tight text-neutral-900">
          {isProcessingAsync ? 'Payment Processing' : 'Payment Successful!'}
        </h1>
        <p className="text-xl text-neutral-500 max-w-lg">
          {isProcessingAsync
            ? 'Your payment has been submitted and is currently clearing. We will email you once your order is confirmed.'
            : "Thank you for your order. We've sent a confirmation email with your order details."}
        </p>

        {summary && (
          <div className="inline-flex flex-wrap items-center justify-center gap-4 px-5 py-2.5 rounded-xl bg-neutral-50 border text-sm text-neutral-700">
            {summary.orderId && (
              <span>
                Order <strong className="font-mono">#{summary.orderId.split('-')[0].toUpperCase()}</strong>
              </span>
            )}
            <span className="text-neutral-300">|</span>
            <span>
              Total: <strong>{formatCurrency(summary.totalAmount, summary.currency)}</strong>
            </span>
          </div>
        )}

        {isAuthenticated && (
          <Button onClick={() => navigateAway('/profile')} variant="outline" className="mt-8">
            View Order History
          </Button>
        )}
      </div>

      {!isAuthenticated && (
        <div className="max-w-md mx-auto bg-white p-8 rounded-2xl shadow-xl border border-neutral-100">
          <div className="text-center mb-8">
            <h2 className="text-2xl font-bold mb-2">Track Your Order</h2>
            <p className="text-neutral-500 text-sm">
              {mode === 'register'
                ? "Create an account to easily track this order and speed up future checkouts."
                : "Log in to your existing account to securely link this order to your history."}
            </p>
          </div>

          {step === 1 ? (
            <form onSubmit={mode === 'register' ? handleRegister : handleLogin} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email Address</Label>
                <Input
                  id="email"
                  type="email"
                  placeholder="The email used for your order"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  readOnly={mode === 'login'}
                  required
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">{mode === 'register' ? 'Create Password' : 'Password'}</Label>
                <Input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              <div className="flex justify-center py-2">
                <Turnstile
                  ref={turnstileRef}
                  siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!}
                  onSuccess={(token) => setCfToken(token)}
                  onExpire={() => setCfToken(null)}
                  onError={() => setCfToken(null)}
                />
              </div>
              <Button type="submit" className="w-full" disabled={isRegistering || !cfToken}>
                {isRegistering ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                {mode === 'register' ? 'Create Account' : 'Log In & Link Order'}
                <ArrowRight className="w-4 h-4 ml-2" />
              </Button>
            </form>
          ) : (
            <form onSubmit={handleVerify} className="space-y-6 flex flex-col items-center">
              <div className="text-center mb-2 space-y-2">
                <Label>Enter Verification Code</Label>
                <p className="text-xs text-neutral-500">We sent a 6-digit code to {email}</p>
              </div>

              <InputOTP maxLength={6} value={otp} onChange={setOtp}>
                <InputOTPGroup>
                  <InputOTPSlot index={0} />
                  <InputOTPSlot index={1} />
                  <InputOTPSlot index={2} />
                  <InputOTPSlot index={3} />
                  <InputOTPSlot index={4} />
                  <InputOTPSlot index={5} />
                </InputOTPGroup>
              </InputOTP>

              <Button type="submit" className="w-full mt-4" disabled={isRegistering || otp.length !== 6}>
                {isRegistering ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                Verify & Link Orders
              </Button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

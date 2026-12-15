'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import { Eye, EyeOff, ShieldCheck, ArrowLeft, KeyRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { motion } from 'framer-motion';

import { Button } from '@/components/ui/button';
import { FloatingInput } from '@/components/ui/floating-input';
import { apiClient } from '@/lib/api';
import { useStaffAuthStore } from '@/store/staffAuth';
import { useAuthStore } from '@/store/auth';
import { StaffLoginSchema, StaffLoginFormData, getSafeCallbackUrl } from '@/lib/validations';

function StaffLoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = searchParams.get('callbackUrl');
  const setStaff = useStaffAuthStore((state) => state.setStaff);
  const isAuthenticated = useStaffAuthStore((state) => state.isAuthenticated);

  const [isLoading, setIsLoading] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [cfToken, setCfToken] = useState<string | null>(null);
  const [mfaChallenge, setMfaChallenge] = useState<{ mfaToken: string; email: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const turnstileRef = useRef<TurnstileInstance | null>(null);
  const hasClearedStaleRef = useRef(false);
  const isSubmittingAuthRef = useRef(false);

  // Clear stale staff store ONCE on mount when redirected by middleware with callbackUrl.
  // Never call /admin/auth/logout here or re-run when isAuthenticated flips true after login.
  useEffect(() => {
    setIsMounted(true);
    if (callbackUrl && !hasClearedStaleRef.current) {
      hasClearedStaleRef.current = true;
      setStaff(null);
    }
  }, [callbackUrl, setStaff]);

  useEffect(() => {
    if (!callbackUrl && isAuthenticated && !isSubmittingAuthRef.current) {
      router.replace('/staff');
    }
  }, [isAuthenticated, router, callbackUrl]);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<StaffLoginFormData>({
    resolver: zodResolver(StaffLoginSchema),
  });

  const onSubmit = async (data: StaffLoginFormData) => {
    if (!cfToken) {
      toast.error('Please complete the security check');
      return;
    }

    setIsLoading(true);
    try {
      const response = await apiClient.post('/admin/auth/login', {
        ...data,
        cfToken,
      });

      if (response.data?.mfaRequired && response.data?.mfaToken) {
        setMfaChallenge({
          mfaToken: response.data.mfaToken,
          email: response.data.email || data.email,
        });
        setMfaCode('');
        setUseRecoveryCode(false);
        toast.info('Enter your 2FA authenticator code to continue');
        return;
      }

      isSubmittingAuthRef.current = true;
      useAuthStore.getState().setAuth(null);
      setStaff(response.data.staff);

      const safeCallbackUrl = getSafeCallbackUrl(callbackUrl, '/staff');

      toast.success('Staff authenticated successfully');
      window.location.href = safeCallbackUrl;
    } catch (error: any) {
      setCfToken(null);
      turnstileRef.current?.reset();
      toast.error(error.response?.data?.error || 'Staff authentication failed');
    } finally {
      setIsLoading(false);
    }
  };

  const onVerifyMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!mfaChallenge) return;

    const trimmedCode = mfaCode.trim();
    if (trimmedCode.length < 6) {
      toast.error(useRecoveryCode ? 'Enter your 8-character recovery code' : 'Enter the 6-digit authenticator code');
      return;
    }

    setIsLoading(true);
    try {
      const response = await apiClient.post('/admin/auth/login/mfa', {
        mfaToken: mfaChallenge.mfaToken,
        code: trimmedCode,
      });

      isSubmittingAuthRef.current = true;
      useAuthStore.getState().setAuth(null);
      setStaff(response.data.staff);

      const safeCallbackUrl = getSafeCallbackUrl(callbackUrl, '/staff');
      toast.success('Two-factor authentication verified');
      window.location.href = safeCallbackUrl;
    } catch (error: any) {
      const status = error.response?.status;
      const msg = error.response?.data?.error || 'Verification failed';
      toast.error(msg);
      if (status === 429 || /expired/i.test(msg)) {
        setMfaChallenge(null);
        setMfaCode('');
        setCfToken(null);
        turnstileRef.current?.reset();
      }
    } finally {
      setIsLoading(false);
    }
  };

  if (mfaChallenge) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 15 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: "easeOut" }}
        className="space-y-8"
      >
        <div className="space-y-3 text-center">
          <div className="inline-flex items-center justify-center p-3 bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 rounded-2xl shadow-sm mb-2">
            <KeyRound className="w-7 h-7" />
          </div>
          <h1 className="text-3xl font-bold tracking-tight">Two-Factor Verification</h1>
          <p className="text-sm text-muted-foreground">
            {useRecoveryCode
              ? `Enter one of your single-use recovery codes for ${mfaChallenge.email}.`
              : `Enter the 6-digit code from your authenticator app for ${mfaChallenge.email}.`}
          </p>
        </div>

        <form onSubmit={onVerifyMfa} className="space-y-6">
          <div className="space-y-2">
            <FloatingInput
              id="mfa-code"
              label={useRecoveryCode ? 'Recovery Code (XXXX-XXXX)' : '6-Digit Authenticator Code'}
              type="text"
              inputMode={useRecoveryCode ? 'text' : 'numeric'}
              autoComplete="one-time-code"
              maxLength={useRecoveryCode ? 16 : 6}
              value={mfaCode}
              onChange={(e) =>
                setMfaCode(
                  useRecoveryCode
                    ? e.target.value.toUpperCase()
                    : e.target.value.replace(/\D/g, '').slice(0, 6)
                )
              }
              autoFocus
            />
          </div>

          <Button
            type="submit"
            className="w-full h-12 text-base font-medium rounded-xl shadow-sm transition-all"
            disabled={isLoading || mfaCode.trim().length < 6}
          >
            {isLoading ? (
              <span className="flex items-center gap-2">
                <span className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
                Verifying...
              </span>
            ) : (
              'Verify & Access Portal'
            )}
          </Button>
        </form>

        <div className="flex flex-col items-center gap-3 pt-4 border-t border-border/60 text-xs">
          <button
            type="button"
            onClick={() => {
              setUseRecoveryCode(!useRecoveryCode);
              setMfaCode('');
            }}
            className="font-medium text-primary hover:underline cursor-pointer"
          >
            {useRecoveryCode ? 'Use authenticator app code instead' : 'Lost your device? Use a recovery code'}
          </button>
          <button
            type="button"
            onClick={() => {
              setMfaChallenge(null);
              setMfaCode('');
              setCfToken(null);
              turnstileRef.current?.reset();
            }}
            className="inline-flex items-center text-muted-foreground hover:text-foreground transition-colors gap-1.5 cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Staff Login
          </button>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: "easeOut" }}
      className="space-y-8"
    >
      <div className="space-y-3 text-center">
        <div className="inline-flex items-center justify-center p-3 bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 rounded-2xl shadow-sm mb-2">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">Staff Portal</h1>
        <p className="text-sm text-muted-foreground">
          Enter your back-office credentials to manage catalog, orders, and storefront settings.
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        <div className="space-y-4">
          <div className="space-y-1">
            <FloatingInput
              id="admin-email"
              label="Staff Email Address"
              type="email"
              autoComplete="email"
              {...register('email')}
            />
            {errors.email && (
              <p className="text-xs text-destructive">{errors.email.message}</p>
            )}
          </div>

          <div className="space-y-1">
            <FloatingInput
              id="admin-password"
              label="Password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              {...register('password')}
              endAdornment={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span className="sr-only">
                    {showPassword ? 'Hide password' : 'Show password'}
                  </span>
                </Button>
              }
            />
            {errors.password && (
              <p className="text-xs text-destructive">{errors.password.message}</p>
            )}
            <div className="flex justify-end pt-1">
              <Link
                href="/staff/forgot-password"
                className="text-xs font-medium text-primary hover:underline"
              >
                Forgot password?
              </Link>
            </div>
          </div>
        </div>

        <div className="flex justify-center py-1">
          <div className="w-[300px] h-[65px] relative">
            {!cfToken && (
              <div className="absolute inset-0 bg-muted animate-pulse rounded-md pointer-events-none" />
            )}
            {isMounted && (
              <div className="absolute inset-0">
                <Turnstile
                  ref={turnstileRef}
                  siteKey={process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY!}
                  onSuccess={(token) => setCfToken(token)}
                  onExpire={() => setCfToken(null)}
                  onError={() => setCfToken(null)}
                  options={{ action: 'staff_login' }}
                />
              </div>
            )}
          </div>
        </div>

        <Button
          type="submit"
          className="w-full h-12 text-base font-medium rounded-xl shadow-sm transition-all"
          disabled={!isMounted ? false : (isLoading || !cfToken)}
        >
          {isLoading ? (
            <span className="flex items-center gap-2">
              <span className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
              Authenticating...
            </span>
          ) : (
            'Access Staff Portal'
          )}
        </Button>
      </form>

      <div className="pt-4 border-t border-border/60 text-center">
        <Link
          href="/"
          className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground transition-colors gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Return to Storefront
        </Link>
      </div>
    </motion.div>
  );
}

export default function StaffLoginPage() {
  return (
    <Suspense fallback={
      <div className="flex justify-center items-center h-48">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
      </div>
    }>
      <StaffLoginContent />
    </Suspense>
  );
}

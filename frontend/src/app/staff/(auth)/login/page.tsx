'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import { Eye, EyeOff, ShieldCheck, ArrowLeft } from 'lucide-react';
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

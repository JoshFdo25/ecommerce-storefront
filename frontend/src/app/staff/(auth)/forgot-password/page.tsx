'use client';

import { useState, useEffect, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Turnstile, type TurnstileInstance } from '@marsidev/react-turnstile';
import { ShieldCheck, ArrowLeft, MailCheck } from 'lucide-react';
import Link from 'next/link';
import { toast } from 'sonner';
import { motion } from 'framer-motion';

import { Button } from '@/components/ui/button';
import { FloatingInput } from '@/components/ui/floating-input';
import { ForgotPasswordSchema, ForgotPasswordFormData } from '@/lib/validations';
import { apiClient } from '@/lib/api';

export default function StaffForgotPasswordPage() {
  const [isLoading, setIsLoading] = useState(false);
  const [isMounted, setIsMounted] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [cfToken, setCfToken] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileInstance | null>(null);

  useEffect(() => {
    setIsMounted(true);
  }, []);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ForgotPasswordFormData>({
    resolver: zodResolver(ForgotPasswordSchema),
  });

  const onSubmit = async (data: ForgotPasswordFormData) => {
    if (!cfToken) {
      toast.error('Please complete the security check');
      return;
    }

    setIsLoading(true);
    try {
      await apiClient.post('/admin/auth/forgot-password', {
        email: data.email.trim().toLowerCase(),
        cfToken,
      });
      setIsSubmitted(true);
      toast.success('Reset instructions sent if the staff account exists.');
    } catch (error: any) {
      setCfToken(null);
      turnstileRef.current?.reset();
      toast.error(error.response?.data?.error || 'Failed to request password reset');
    } finally {
      setIsLoading(false);
    }
  };

  if (isSubmitted) {
    return (
      <motion.div
        initial={{ opacity: 0, y: 15 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: 'easeOut' }}
        className="space-y-6 text-center"
      >
        <div className="inline-flex items-center justify-center p-3 bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 rounded-2xl shadow-sm">
          <MailCheck className="w-7 h-7" />
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight">Check your staff inbox</h1>
          <p className="text-sm text-muted-foreground">
            If an active staff account exists for that email, we&apos;ve sent a password reset link that expires in 15 minutes.
          </p>
        </div>
        <div className="pt-4 border-t border-border/60">
          <Link
            href="/staff/login"
            className="inline-flex items-center text-sm font-medium text-primary hover:underline gap-1.5"
          >
            <ArrowLeft className="w-4 h-4" />
            Return to Staff Login
          </Link>
        </div>
      </motion.div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 15 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
      className="space-y-8"
    >
      <div className="space-y-3 text-center">
        <div className="inline-flex items-center justify-center p-3 bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 rounded-2xl shadow-sm mb-2">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">Reset Staff Password</h1>
        <p className="text-sm text-muted-foreground">
          Enter your staff email address and we&apos;ll send you a secure password reset link.
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
        <div className="space-y-1">
          <FloatingInput
            id="staff-reset-email"
            label="Staff Email Address"
            type="email"
            autoComplete="email"
            {...register('email')}
          />
          {errors.email && (
            <p className="text-xs text-destructive">{errors.email.message}</p>
          )}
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
                  options={{ action: 'staff_forgot_password' }}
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
              Sending Reset Link...
            </span>
          ) : (
            'Send Staff Reset Link'
          )}
        </Button>
      </form>

      <div className="pt-4 border-t border-border/60 text-center">
        <Link
          href="/staff/login"
          className="inline-flex items-center text-xs text-muted-foreground hover:text-foreground transition-colors gap-1.5"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          Return to Staff Login
        </Link>
      </div>
    </motion.div>
  );
}

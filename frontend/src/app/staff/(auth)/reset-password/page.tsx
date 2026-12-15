'use client';

import { useState, useEffect, Suspense } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, ShieldCheck, ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { motion } from 'framer-motion';

import { Button } from '@/components/ui/button';
import { FloatingInput } from '@/components/ui/floating-input';
import { ResetPasswordSchema, ResetPasswordFormData } from '@/lib/validations';
import { apiClient } from '@/lib/api';
import { useStaffAuthStore } from '@/store/staffAuth';

function StaffResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [token, setToken] = useState<string | null>(() => searchParams.get('token'));
  const [email, setEmail] = useState<string | null>(() => searchParams.get('email'));

  useEffect(() => {
    const paramToken = searchParams.get('token');
    const paramEmail = searchParams.get('email');
    if (paramToken) setToken(paramToken);
    if (paramEmail) setEmail(paramEmail);

    // Strip reset token and email from the URL bar & history immediately after capturing into memory
    if (typeof window !== 'undefined' && window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [searchParams]);

  const [isLoading, setIsLoading] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<ResetPasswordFormData>({
    resolver: zodResolver(ResetPasswordSchema),
    mode: 'onChange',
  });

  const password = watch('newPassword') || '';
  const hasMinLength = password.length >= 8;
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSpecial = /[^a-zA-Z0-9]/.test(password);

  const satisfiedCount = [hasMinLength, hasLower, hasUpper, hasNumber, hasSpecial].filter(Boolean).length;
  let strengthColor = 'bg-muted';
  if (satisfiedCount === 5) strengthColor = 'bg-green-500';
  else if (satisfiedCount >= 3) strengthColor = 'bg-yellow-500';
  else if (satisfiedCount > 0) strengthColor = 'bg-red-500';

  const getMissingRequirements = () => {
    const missing = [];
    if (!hasMinLength) missing.push('8 characters');
    if (!hasUpper) missing.push('uppercase letter');
    if (!hasLower) missing.push('lowercase letter');
    if (!hasNumber) missing.push('number');
    if (!hasSpecial) missing.push('special character');
    return missing;
  };

  const missingReqs = getMissingRequirements();

  const onSubmit = async (data: ResetPasswordFormData) => {
    if (!token || !email) {
      toast.error('Invalid reset link. Please request a new one.');
      return;
    }

    setIsLoading(true);
    try {
      const payload = {
        email,
        token,
        newPassword: data.newPassword,
      };

      await apiClient.post('/admin/auth/reset-password', payload);

      // Clear any stale staff session in this browser so /staff/login doesn't bounce back to /staff
      useStaffAuthStore.getState().setStaff(null);
      toast.success('Staff password has been reset successfully!');
      router.replace('/staff/login');
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Failed to reset staff password');
    } finally {
      setIsLoading(false);
    }
  };

  if (!token || !email) {
    return (
      <motion.div 
        initial={{ opacity: 0, x: 20 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.4, ease: "easeOut" }}
        className="space-y-8 text-center"
      >
        <div className="inline-flex items-center justify-center p-3 bg-destructive/10 text-destructive rounded-2xl shadow-sm mb-2">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <h1 className="text-xl font-bold tracking-tight text-destructive">Invalid Staff Reset Link</h1>
        <p className="text-sm text-muted-foreground">
          This password reset link is invalid or missing required parameters.
        </p>
        <div className="pt-4">
          <Link href="/staff/login" className="font-medium text-primary hover:underline inline-flex items-center gap-1.5">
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
      transition={{ duration: 0.35, ease: "easeOut" }}
      className="space-y-8"
    >
      <div className="space-y-3 text-center">
        <div className="inline-flex items-center justify-center p-3 bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 rounded-2xl shadow-sm mb-2">
          <ShieldCheck className="w-7 h-7" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight">Set Staff Password</h1>
        <p className="text-sm text-muted-foreground">
          Enter your new back-office credential for <strong className="text-foreground">{email}</strong>.
        </p>
      </div>

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
        <div className="space-y-2">
          <FloatingInput
            id="newPassword"
            label="New Staff Password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            {...register('newPassword')}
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
          {/* Password Strength Meter */}
          <div className="space-y-1 mt-2">
            <div className="flex gap-1 h-1.5 w-full">
              {[1, 2, 3, 4, 5].map((level) => (
                <div
                  key={level}
                  className={`h-full flex-1 rounded-full transition-colors ${
                    level <= satisfiedCount ? strengthColor : 'bg-muted'
                  }`}
                />
              ))}
            </div>
            {password.length > 0 && missingReqs.length > 0 && (
              <p className="text-[0.8rem] text-muted-foreground">
                Missing: {missingReqs.join(', ')}
              </p>
            )}
          </div>
          {errors.newPassword && (
            <p className="text-sm text-destructive">{errors.newPassword.message}</p>
          )}
        </div>

        <div className="space-y-2">
          <FloatingInput
            id="confirmPassword"
            label="Confirm Password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="new-password"
            {...register('confirmPassword')}
          />
          {errors.confirmPassword && (
            <p className="text-sm text-destructive">{errors.confirmPassword.message}</p>
          )}
        </div>

        <Button type="submit" className="w-full mt-4 h-12 text-base font-medium rounded-xl shadow-sm" disabled={isLoading}>
          {isLoading ? 'Updating Password...' : 'Reset Staff Password'}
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

export default function StaffResetPasswordPage() {
  return (
    <Suspense fallback={<div className="w-[400px] h-[400px] bg-muted animate-pulse rounded-xl" />}>
      <StaffResetPasswordForm />
    </Suspense>
  );
}

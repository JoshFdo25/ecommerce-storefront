'use client';

import { useState, useEffect } from 'react';
import { useParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Eye, EyeOff, ShieldCheck, Check, X } from 'lucide-react';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import { useStaffAuthStore } from '@/store/staffAuth';
import { useAuthStore } from '@/store/auth';
import { Button } from "@/components/ui/button";
import { FloatingInput } from "@/components/ui/floating-input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AcceptInviteSchema, AcceptInviteFormData } from '@/lib/validations';

export default function InviteAcceptancePage() {
    const params = useParams();
    const { setStaff } = useStaffAuthStore();
    
    const [token, setToken] = useState<string>(() => (typeof params?.token === 'string' ? params.token : ''));

    useEffect(() => {
        if (typeof params?.token === 'string' && params.token) {
            setToken(params.token);
        }
        // Scrub the raw invite token from the browser URL bar & history immediately after capture
        if (typeof window !== 'undefined' && window.location.pathname !== '/staff/invite') {
            window.history.replaceState(null, '', '/staff/invite');
        }
    }, [params?.token]);

    const [isLoading, setIsLoading] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const [showConfirmPassword, setShowConfirmPassword] = useState(false);

    const {
        register,
        handleSubmit,
        watch,
        formState: { errors },
    } = useForm<AcceptInviteFormData>({
        resolver: zodResolver(AcceptInviteSchema),
        mode: 'onChange',
        defaultValues: {
            firstName: '',
            lastName: '',
            password: '',
            confirmPassword: '',
        }
    });

    const password = watch('password') || '';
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

    const onSubmit = async (data: AcceptInviteFormData) => {
        setIsLoading(true);

        try {
            const res = await apiClient.post('/admin/auth/accept-invite', {
                token,
                password: data.password,
                firstName: data.firstName.trim(),
                lastName: data.lastName.trim(),
            });
            
            useAuthStore.getState().setAuth(null);
            setStaff(res.data.staff);
            toast.success("Staff account created successfully!");
            window.location.href = '/staff';
        } catch (error: any) {
            const responseData = error.response?.data;
            if (responseData?.details && Array.isArray(responseData.details) && responseData.details.length > 0) {
                toast.error(responseData.details[0].message || "Invalid submission details");
            } else {
                toast.error(responseData?.error || "Failed to create staff account. The invitation link might be expired.");
            }
        } finally {
            setIsLoading(false);
        }
    };

    if (!token) {
        return (
            <Card className="w-full max-w-md mx-auto my-12 border-destructive/30">
                <CardContent className="pt-6 text-center text-destructive space-y-2">
                    <p className="font-semibold">Invalid Invite Link</p>
                    <p className="text-sm text-muted-foreground">The invitation link is missing or corrupted. Please contact your store administrator.</p>
                </CardContent>
            </Card>
        );
    }

    return (
        <Card className="w-full max-w-lg mx-auto my-8 shadow-sm">
            <CardHeader className="space-y-2 text-center pb-6">
                <div className="w-12 h-12 rounded-2xl bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 flex items-center justify-center mx-auto shadow-xs">
                    <ShieldCheck className="w-6 h-6" />
                </div>
                <CardTitle className="text-2xl font-bold tracking-tight">Accept Staff Invitation</CardTitle>
                <CardDescription className="text-sm text-muted-foreground">
                    Complete your back-office staff profile and secure your account.
                </CardDescription>
            </CardHeader>
            <CardContent>
                <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1">
                            <FloatingInput 
                                id="firstName" 
                                label="First Name" 
                                autoComplete="given-name"
                                {...register('firstName')}
                            />
                            {errors.firstName && (
                                <p className="text-xs text-destructive">{errors.firstName.message}</p>
                            )}
                        </div>
                        <div className="space-y-1">
                            <FloatingInput 
                                id="lastName" 
                                label="Last Name" 
                                autoComplete="family-name"
                                {...register('lastName')}
                            />
                            {errors.lastName && (
                                <p className="text-xs text-destructive">{errors.lastName.message}</p>
                            )}
                        </div>
                    </div>

                    <div className="space-y-1">
                        <FloatingInput
                            id="password"
                            label="Password"
                            type={showPassword ? 'text' : 'password'}
                            autoComplete="new-password"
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

                        {/* Password Strength Meter */}
                        {password && (
                            <div className="space-y-2 pt-1">
                                <div className="flex gap-1 h-1.5 w-full">
                                    {[1, 2, 3, 4, 5].map((level) => (
                                        <div
                                            key={level}
                                            className={`h-full flex-1 rounded-full transition-colors duration-300 ${
                                                satisfiedCount >= level ? strengthColor : 'bg-muted'
                                            }`}
                                        />
                                    ))}
                                </div>
                                <div className="grid grid-cols-2 gap-1 text-[11px] text-muted-foreground pt-1">
                                    <span className={`flex items-center gap-1 ${hasMinLength ? 'text-green-600 font-medium' : ''}`}>
                                        {hasMinLength ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} At least 8 characters
                                    </span>
                                    <span className={`flex items-center gap-1 ${hasUpper ? 'text-green-600 font-medium' : ''}`}>
                                        {hasUpper ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} Uppercase letter
                                    </span>
                                    <span className={`flex items-center gap-1 ${hasLower ? 'text-green-600 font-medium' : ''}`}>
                                        {hasLower ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} Lowercase letter
                                    </span>
                                    <span className={`flex items-center gap-1 ${hasNumber ? 'text-green-600 font-medium' : ''}`}>
                                        {hasNumber ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} Number (0-9)
                                    </span>
                                    <span className={`flex items-center gap-1 col-span-2 ${hasSpecial ? 'text-green-600 font-medium' : ''}`}>
                                        {hasSpecial ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />} Special character (!@#$%^&*)
                                    </span>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="space-y-1">
                        <FloatingInput
                            id="confirmPassword"
                            label="Confirm Password"
                            type={showConfirmPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            {...register('confirmPassword')}
                            endAdornment={
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="absolute right-0 top-0 h-full px-3 py-2 hover:bg-transparent"
                                    onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                                    tabIndex={-1}
                                >
                                    {showConfirmPassword ? (
                                        <EyeOff className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                                    ) : (
                                        <Eye className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                                    )}
                                    <span className="sr-only">
                                        {showConfirmPassword ? 'Hide password' : 'Show password'}
                                    </span>
                                </Button>
                            }
                        />
                        {errors.confirmPassword && (
                            <p className="text-xs text-destructive">{errors.confirmPassword.message}</p>
                        )}
                    </div>

                    <Button type="submit" className="w-full h-11 text-sm font-medium mt-2" disabled={isLoading}>
                        {isLoading ? (
                            <span className="flex items-center gap-2">
                                <span className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin" />
                                Creating Staff Account...
                            </span>
                        ) : (
                            'Create Staff Account'
                        )}
                    </Button>
                </form>
            </CardContent>
        </Card>
    );
}

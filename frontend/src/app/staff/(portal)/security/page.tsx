'use client';

import { useState, useEffect, useCallback } from 'react';
import { format } from 'date-fns';
import {
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Copy,
  Check,
  Loader2,
  Smartphone,
  AlertTriangle,
} from 'lucide-react';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api';
import { useStaffAuthStore } from '@/store/staffAuth';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

interface MfaStatus {
  totpEnabled: boolean;
  totpEnabledAt: string | null;
  remainingRecoveryCodes: number;
}

interface MfaSetupPayload {
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
}

export default function StaffSecurityPage() {
  const { updateStaff } = useStaffAuthStore();

  const [status, setStatus] = useState<MfaStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  // Enrollment state
  const [setupData, setSetupData] = useState<MfaSetupPayload | null>(null);
  const [isSettingUp, setIsSettingUp] = useState(false);
  const [enablePassword, setEnablePassword] = useState('');
  const [enableCode, setEnableCode] = useState('');
  const [isEnabling, setIsEnabling] = useState(false);
  const [copiedSecret, setCopiedSecret] = useState(false);

  // Newly issued recovery codes (shown once right after enabling)
  const [freshRecoveryCodes, setFreshRecoveryCodes] = useState<string[] | null>(null);
  const [copiedRecoveryCodes, setCopiedRecoveryCodes] = useState(false);

  // Disable state
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');
  const [isDisabling, setIsDisabling] = useState(false);

  const fetchStatus = useCallback(async () => {
    setIsLoading(true);
    try {
      const { data } = await apiClient.get<MfaStatus>('/admin/auth/mfa/status');
      setStatus(data);
      updateStaff({ totpEnabled: data.totpEnabled });
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Failed to load MFA security status');
    } finally {
      setIsLoading(false);
    }
  }, [updateStaff]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleStartSetup = async () => {
    setIsSettingUp(true);
    try {
      const { data } = await apiClient.post<MfaSetupPayload>('/admin/auth/mfa/setup');
      setSetupData(data);
      setEnablePassword('');
      setEnableCode('');
      setFreshRecoveryCodes(null);
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Could not initialize 2FA setup');
    } finally {
      setIsSettingUp(false);
    }
  };

  const handleEnableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!enablePassword || enableCode.trim().length !== 6) {
      toast.error('Enter your current password and the 6-digit authenticator code');
      return;
    }

    setIsEnabling(true);
    try {
      const { data } = await apiClient.post<{ enabled: boolean; recoveryCodes: string[] }>(
        '/admin/auth/mfa/enable',
        {
          currentPassword: enablePassword,
          code: enableCode.trim(),
        }
      );
      setSetupData(null);
      setEnablePassword('');
      setEnableCode('');
      setFreshRecoveryCodes(data.recoveryCodes);
      toast.success('Two-factor authentication enabled! Save your recovery codes now.');
      await fetchStatus();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Failed to enable 2FA');
    } finally {
      setIsEnabling(false);
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disablePassword || disableCode.trim().length < 6) {
      toast.error('Enter your password and an authenticator or recovery code');
      return;
    }

    setIsDisabling(true);
    try {
      await apiClient.post('/admin/auth/mfa/disable', {
        currentPassword: disablePassword,
        code: disableCode.trim(),
      });
      setDisablePassword('');
      setDisableCode('');
      setFreshRecoveryCodes(null);
      toast.success('Two-factor authentication has been disabled.');
      await fetchStatus();
    } catch (error: any) {
      toast.error(error?.response?.data?.error || 'Failed to disable 2FA');
    } finally {
      setIsDisabling(false);
    }
  };

  const copyText = async (text: string, onDone: (flag: boolean) => void) => {
    try {
      await navigator.clipboard.writeText(text);
      onDone(true);
      toast.success('Copied to clipboard');
      setTimeout(() => onDone(false), 2000);
    } catch {
      toast.error('Unable to copy to clipboard');
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <KeyRound className="h-6 w-6 text-primary" />
          Account Security &amp; Two-Factor Authentication
        </h1>
        <p className="text-sm text-muted-foreground">
          Protect your back-office staff account with an authenticator app (Google Authenticator, Authy, 1Password, or Apple Passwords).
        </p>
      </div>

      {/* Recovery Codes Banner (shown once right after enabling) */}
      {freshRecoveryCodes && freshRecoveryCodes.length > 0 && (
        <Card className="border-amber-500/50 bg-amber-500/5">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
              <AlertTriangle className="h-5 w-5" />
              Save Your One-Time Recovery Codes
            </CardTitle>
            <CardDescription>
              Store these {freshRecoveryCodes.length} codes in a secure password manager. They will not be shown again, and each code can only be used once if you lose access to your authenticator app.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {freshRecoveryCodes.map((code) => (
                <div
                  key={code}
                  className="rounded-md border bg-background px-3 py-2 text-center font-mono text-sm font-semibold tracking-wider"
                >
                  {code}
                </div>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => copyText(freshRecoveryCodes.join('\n'), setCopiedRecoveryCodes)}
              >
                {copiedRecoveryCodes ? (
                  <Check className="h-4 w-4 mr-2 text-green-600" />
                ) : (
                  <Copy className="h-4 w-4 mr-2" />
                )}
                Copy All Codes
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setFreshRecoveryCodes(null)}
              >
                I have saved these codes
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Main Status Card */}
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <Smartphone className="h-5 w-5" />
              Authenticator App (TOTP 2FA)
            </CardTitle>
            <CardDescription>
              Requires a 6-digit time-based verification code on every staff portal login.
            </CardDescription>
          </div>
          {isLoading ? (
            <Skeleton className="h-6 w-24 rounded-full" />
          ) : status?.totpEnabled ? (
            <Badge className="gap-1">
              <ShieldCheck className="h-3.5 w-3.5" />
              Enabled
            </Badge>
          ) : (
            <Badge variant="secondary" className="gap-1">
              <ShieldAlert className="h-3.5 w-3.5" />
              Not Enabled
            </Badge>
          )}
        </CardHeader>

        <CardContent className="space-y-6">
          {isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-48" />
            </div>
          ) : status?.totpEnabled ? (
            <div className="space-y-6">
              <div className="rounded-lg border bg-muted/30 p-4 text-sm space-y-1">
                <p>
                  <span className="text-muted-foreground">Enabled since: </span>
                  <span className="font-medium">
                    {status.totpEnabledAt
                      ? format(new Date(status.totpEnabledAt), 'PPpp')
                      : 'Active'}
                  </span>
                </p>
                <p>
                  <span className="text-muted-foreground">Unused recovery codes remaining: </span>
                  <span className="font-semibold">{status.remainingRecoveryCodes}</span>
                </p>
              </div>

              <form onSubmit={handleDisableMfa} className="space-y-4 border-t pt-5">
                <div>
                  <h3 className="text-sm font-semibold text-destructive">Disable Two-Factor Authentication</h3>
                  <p className="text-xs text-muted-foreground">
                    Confirm your current password and a valid authenticator or recovery code to turn off 2FA.
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="disable-password">Current Password</Label>
                    <Input
                      id="disable-password"
                      type="password"
                      autoComplete="current-password"
                      value={disablePassword}
                      onChange={(e) => setDisablePassword(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="disable-code">Authenticator or Recovery Code</Label>
                    <Input
                      id="disable-code"
                      type="text"
                      placeholder="123456 or XXXX-XXXX"
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <Button type="submit" variant="destructive" disabled={isDisabling}>
                  {isDisabling && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                  Disable 2FA
                </Button>
              </form>
            </div>
          ) : setupData ? (
            <div className="space-y-6">
              <div className="grid gap-6 md:grid-cols-[220px_1fr] items-start">
                <div className="rounded-xl border bg-white p-3 flex items-center justify-center">
                  {/* Offline data-URI QR code generated by backend */}
                  <img
                    src={setupData.qrCodeDataUrl}
                    alt="Scan this QR code with your authenticator app"
                    className="h-[196px] w-[196px]"
                  />
                </div>
                <div className="space-y-4">
                  <div className="space-y-1">
                    <h3 className="text-sm font-semibold">Step 1: Scan the QR Code</h3>
                    <p className="text-xs text-muted-foreground">
                      Open your authenticator app and scan this QR code, or enter the manual setup key below.
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs text-muted-foreground">Manual Setup Key (Base32)</Label>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 rounded-md border bg-muted px-3 py-2 font-mono text-xs tracking-widest break-all">
                        {setupData.secret}
                      </code>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon"
                        onClick={() => copyText(setupData.secret, setCopiedSecret)}
                      >
                        {copiedSecret ? (
                          <Check className="h-4 w-4 text-green-600" />
                        ) : (
                          <Copy className="h-4 w-4" />
                        )}
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              <form onSubmit={handleEnableMfa} className="space-y-4 border-t pt-5">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">Step 2: Verify &amp; Activate</h3>
                  <p className="text-xs text-muted-foreground">
                    Enter your staff password and the 6-digit code displayed in your authenticator app.
                  </p>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="enable-password">Current Password</Label>
                    <Input
                      id="enable-password"
                      type="password"
                      autoComplete="current-password"
                      value={enablePassword}
                      onChange={(e) => setEnablePassword(e.target.value)}
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="enable-code">6-Digit Authenticator Code</Label>
                    <Input
                      id="enable-code"
                      type="text"
                      inputMode="numeric"
                      placeholder="123456"
                      maxLength={6}
                      value={enableCode}
                      onChange={(e) => setEnableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      required
                    />
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Button type="submit" disabled={isEnabling}>
                    {isEnabling && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    Verify &amp; Enable 2FA
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setSetupData(null)}
                    disabled={isEnabling}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-muted-foreground">
                Add an extra layer of protection to your staff account. Once enabled, signing into the Staff Portal requires both your password and a 6-digit code from your authenticator app.
              </p>
              <Button onClick={handleStartSetup} disabled={isSettingUp}>
                {isSettingUp && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                Set Up Authenticator App
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

-- ==============================================================================
-- 0009: STAFF TOTP MULTI-FACTOR AUTHENTICATION (RFC 6238 2FA)
-- ==============================================================================
-- Adds optional authenticator-app TOTP MFA columns to `public.staff_users`.
-- Note: `totp_secret_encrypted` and `totp_recovery_codes` are NOT granted UPDATE
-- to `storefront_rls` so credential secrets remain isolated just like `password_hash`.

ALTER TABLE public.staff_users
    ADD COLUMN IF NOT EXISTS totp_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS totp_secret_encrypted text,
    ADD COLUMN IF NOT EXISTS totp_recovery_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS totp_enabled_at timestamptz;

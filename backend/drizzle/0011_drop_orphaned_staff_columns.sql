-- ==============================================================================
-- 0011: DROP ORPHANED LEGACY COLUMNS FROM public.staff_users
-- ==============================================================================
-- Removes unused historical columns (`token_version`, `totp_backup_codes`) that
-- are absent from Drizzle `schema.ts` and superseded by Redis revocation keys
-- and `totp_recovery_codes`.

ALTER TABLE public.staff_users
    DROP COLUMN IF EXISTS token_version,
    DROP COLUMN IF EXISTS totp_backup_codes;

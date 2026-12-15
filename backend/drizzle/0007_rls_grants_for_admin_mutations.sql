-- ==============================================================================
-- 0007: LEAST-PRIVILEGE RLS GRANTS & POLICIES FOR ADMIN MUTATIONS
-- ==============================================================================
-- Enables adminController mutations (customer ban, staff role/permission update,
-- staff deactivation) to execute inside withStaffTransaction() under the
-- NOBYPASSRLS `storefront_rls` role without granting write access to sensitive
-- credential columns (password_hash, email, id).

-- 1. Column-scoped UPDATE privileges for internal non-bypass RLS role
GRANT UPDATE (is_active, is_deleted, updated_at) ON public.customers TO storefront_rls;
GRANT UPDATE (role, permissions, is_active, updated_at) ON public.staff_users TO storefront_rls;

-- 2. Admin-only UPDATE RLS policy on public.customers
-- (staff_users_admin_update already exists from 0005_enforce_non_bypass_rls.sql)
DROP POLICY IF EXISTS "customers_admin_update" ON public.customers;

CREATE POLICY "customers_admin_update" ON public.customers FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
);

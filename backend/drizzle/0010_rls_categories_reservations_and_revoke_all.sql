-- ==============================================================================
-- 0010: COMPLETE RLS COVERAGE (categories, inventory_reservations, stripe_events)
--       & REVOKE RESIDUAL PUBLIC/POSTGREST PRIVILEGES
-- ==============================================================================
-- 1. Revoke all residual privileges (including TRUNCATE, TRIGGER, REFERENCES)
--    from Supabase PostgREST roles across all public tables & sequences.
-- 2. Enable RLS + least-privilege policies on `categories` and `inventory_reservations`
--    so `storefront_rls` (NOBYPASSRLS) enforces strict isolation on every table it
--    can access.
-- 3. Enable RLS on `stripe_events` (zero public policies; trusted system webhook only).

-- 1. Lock down PostgREST roles completely
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;

-- 2. Categories RLS (Public SELECT, Active Staff INSERT/UPDATE/DELETE)
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "categories_select_policy" ON public.categories;
DROP POLICY IF EXISTS "categories_staff_insert" ON public.categories;
DROP POLICY IF EXISTS "categories_staff_update" ON public.categories;
DROP POLICY IF EXISTS "categories_staff_delete" ON public.categories;

CREATE POLICY "categories_select_policy" ON public.categories FOR SELECT
USING (true);

CREATE POLICY "categories_staff_insert" ON public.categories FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "categories_staff_update" ON public.categories FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "categories_staff_delete" ON public.categories FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

-- 3. Inventory Reservations RLS (Customer owns row on SELECT/INSERT; Active Staff full access)
ALTER TABLE public.inventory_reservations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "inventory_reservations_select_policy" ON public.inventory_reservations;
DROP POLICY IF EXISTS "inventory_reservations_insert_policy" ON public.inventory_reservations;
DROP POLICY IF EXISTS "inventory_reservations_staff_update" ON public.inventory_reservations;
DROP POLICY IF EXISTS "inventory_reservations_staff_delete" ON public.inventory_reservations;

CREATE POLICY "inventory_reservations_select_policy" ON public.inventory_reservations FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

CREATE POLICY "inventory_reservations_insert_policy" ON public.inventory_reservations FOR INSERT
WITH CHECK (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

CREATE POLICY "inventory_reservations_staff_update" ON public.inventory_reservations FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "inventory_reservations_staff_delete" ON public.inventory_reservations FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

-- 4. Stripe Events RLS (System webhook only — explicit deny-all policy for non-owner roles)
ALTER TABLE public.stripe_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "stripe_events_deny_all" ON public.stripe_events;
CREATE POLICY "stripe_events_deny_all" ON public.stripe_events FOR ALL
USING (false)
WITH CHECK (false);

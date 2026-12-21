-- ==============================================================================
-- 0020: COMPOSITE AUDIT LOG INDEXES, ORDERS SORT FALLBACK & PG_NET CLEANUP
--       (Supabase Performance Audit Round 2 — L2, L3 & L4)
-- ==============================================================================
-- 1. (L2) Replace single-column `idx_staff_audit_logs_action` and
--         `idx_staff_audit_logs_actor_staff_id` with composite sort-aligned
--         indexes `(action, created_at DESC)` and `(actor_staff_id, created_at DESC)`
--         (leading column `actor_staff_id` preserves full FK index coverage).
-- 2. (L3) Add general `idx_orders_created_at_desc` fallback index for Staff Portal
--         "All Orders" (`paymentStatus=all`) chronological pagination at scale.
-- 3. (L4) Clean up legacy failed/timed-out `net._http_response` rows left behind
--         by the dropped `"sync-products-to-algolia"` trigger (no-op if pg_net
--         is absent or restricted).

-- ------------------------------------------------------------------------------
-- 1. L2: Composite sort-aligned indexes on staff_audit_logs
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_staff_audit_logs_action_created_at
    ON public.staff_audit_logs (action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_staff_audit_logs_actor_created_at
    ON public.staff_audit_logs (actor_staff_id, created_at DESC);

DROP INDEX IF EXISTS public.idx_staff_audit_logs_action;
DROP INDEX IF EXISTS public.idx_staff_audit_logs_actor_staff_id;

-- ------------------------------------------------------------------------------
-- 2. L3: Unfiltered chronological fallback index on orders
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_orders_created_at_desc
    ON public.orders (created_at DESC);

-- ------------------------------------------------------------------------------
-- 3. L4: Purge legacy failed pg_net HTTP responses from dropped Algolia trigger
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('net._http_response') IS NOT NULL THEN
        DELETE FROM net._http_response
        WHERE timed_out = true OR error_msg IS NOT NULL OR status_code >= 400;
    END IF;
EXCEPTION
    WHEN insufficient_privilege OR undefined_table THEN
        NULL;
END
$$;

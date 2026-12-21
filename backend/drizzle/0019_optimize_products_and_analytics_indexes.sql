-- ==============================================================================
-- 0019: OPTIMIZE ACTIVE PRODUCT SORT INDEXES & REVENUE ANALYTICS COVERING INDEX
--       (Supabase Performance Audit Round 2 — M2 & M3)
-- ==============================================================================
-- 1. (M2) Replace full-table `created_at_id_idx` with lean partial index
--         `idx_products_active_newest (created_at DESC, id DESC) WHERE is_active = true`
--         for global storefront & admin listings, and drop redundant full-table
--         `price_id_idx` (100% shadowed by `idx_products_active_price_id`).
-- 2. (M3) Add partial covering index `idx_orders_revenue_analytics` with
--         `INCLUDE (total_amount, refunded_amount)` so `adminController.getAnalytics`
--         executes as an Index-Only Scan with zero heap fetches at scale.

-- ------------------------------------------------------------------------------
-- 1. M2: Active-only newest sort index + drop redundant full-table product indexes
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_products_active_newest
    ON public.products (created_at DESC, id DESC)
    WHERE is_active = true;

DROP INDEX IF EXISTS public.created_at_id_idx;
DROP INDEX IF EXISTS public.price_id_idx;

-- ------------------------------------------------------------------------------
-- 2. M3: Partial covering index for Index-Only revenue analytics on orders
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_orders_revenue_analytics
    ON public.orders (payment_status)
    INCLUDE (total_amount, refunded_amount)
    WHERE payment_status IN ('paid', 'partially_refunded');

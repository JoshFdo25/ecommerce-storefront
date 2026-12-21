-- ==============================================================================
-- 0017: INDEX HYGIENE, SCALE SORT INDEXES & ROLE-LEVEL TIMEOUT GUARDRAILS
--       (Supabase Performance Audit — M1, M2, M3, M4 index, M5)
-- ==============================================================================
-- 1. (M1) Add composite & partial sort indexes for high-growth tables (`orders`,
--         `stripe_events`) and replace single-column `idx_orders_customer_id` with
--         `(customer_id, created_at DESC)` (preserving FK coverage on leading col).
-- 2. (M2) Add active-catalog partial composite indexes (`WHERE is_active = true`)
--         on `public.products` matching storefront sort orders.
-- 3. (M3) Drop 2 genuinely redundant duplicate indexes (`idx_cart_items_customer_id`,
--         `idx_customers_stripe_customer_id`).
-- 4. (M4) Add active-customer sort index (`WHERE is_deleted = false`) to back
--         paginated Staff Portal customer listing.
-- 5. (M5) Enforce role-level timeouts on `storefront_rls` (`statement_timeout=15s`,
--         `lock_timeout=8s`, `idle_in_transaction_session_timeout=30s`) and protect
--         `postgres` from abandoned idle-in-transaction lock holds (`30s`).
--
-- Note for zero-downtime production rollouts on large tables: run CREATE INDEX
-- statements individually with `CONCURRENTLY` outside a transaction block.

-- ------------------------------------------------------------------------------
-- 1. M1: Composite & partial sort indexes on orders and stripe_events
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_orders_placed_created_at
    ON public.orders (created_at DESC)
    WHERE payment_status IN (
        'processing', 'paid', 'partially_refunded', 'refunded', 'disputed', 'refund_required'
    ) OR paid_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_customer_created_at
    ON public.orders (customer_id, created_at DESC);

DROP INDEX IF EXISTS public.idx_orders_customer_id;

CREATE INDEX IF NOT EXISTS idx_orders_pending_unpaid_created_at
    ON public.orders (created_at)
    WHERE status = 'pending' AND payment_status IN ('unpaid', 'failed');

CREATE INDEX IF NOT EXISTS idx_stripe_events_created_at
    ON public.stripe_events (created_at);

-- ------------------------------------------------------------------------------
-- 2. M2: Active-catalog partial composite indexes on products
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_products_active_cat_newest
    ON public.products (category_id, created_at DESC, id DESC)
    WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_products_active_price_id
    ON public.products (price, id)
    WHERE is_active = true;

-- ------------------------------------------------------------------------------
-- 3. M3: Drop 2 genuinely redundant duplicate indexes
-- ------------------------------------------------------------------------------
DROP INDEX IF EXISTS public.idx_cart_items_customer_id;
DROP INDEX IF EXISTS public.idx_customers_stripe_customer_id;

-- ------------------------------------------------------------------------------
-- 4. M4: Partial sort index backing paginated active customer list
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_customers_active_created_at
    ON public.customers (created_at DESC)
    WHERE is_deleted = false;

-- ------------------------------------------------------------------------------
-- 5. M5: Role-level timeout guardrails (Supavisor Transaction Mode compatible)
-- ------------------------------------------------------------------------------
ALTER ROLE storefront_rls SET statement_timeout = '15s';
ALTER ROLE storefront_rls SET lock_timeout = '8s';
ALTER ROLE storefront_rls SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE postgres SET idle_in_transaction_session_timeout = '30s';

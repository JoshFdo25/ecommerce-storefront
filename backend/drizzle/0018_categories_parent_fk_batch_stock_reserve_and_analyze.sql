-- ==============================================================================
-- 0018: CATEGORIES SELF-REFERENCING FK/INDEX, SET-BASED BATCH STOCK RESERVATION
--       & PLANNER ANALYZE (Supabase Performance Audit — L2 & L3)
-- ==============================================================================
-- 1. (L2) Add self-referencing FK (`ON DELETE SET NULL`), self-cycle CHECK
--         constraint, and covering index on `public.categories(parent_id)`.
-- 2. (L3) Add set-based `public.reserve_products_stock_batch(uuid[], integer[])`
--         to lock, validate, and decrement all checkout items in a single DB
--         round-trip (ordered deterministically by `id ASC FOR UPDATE` to prevent
--         deadlocks), preserving identical `P0001` domain error messages.
-- 3. (L3) Refresh PostgreSQL planner statistics (`ANALYZE`) across `public` tables
--         so small tables like `customer_profiles` no longer carry `reltuples = -1`.

-- ------------------------------------------------------------------------------
-- 1. L2: categories.parent_id self-referencing FK, self-cycle CHECK, and index
-- ------------------------------------------------------------------------------
UPDATE public.categories c
SET parent_id = NULL
WHERE c.parent_id IS NOT NULL
  AND (
      c.parent_id = c.id
      OR NOT EXISTS (SELECT 1 FROM public.categories p WHERE p.id = c.parent_id)
  );

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'categories_parent_id_fkey'
          AND conrelid = 'public.categories'::regclass
    ) THEN
        ALTER TABLE public.categories
            ADD CONSTRAINT categories_parent_id_fkey
            FOREIGN KEY (parent_id) REFERENCES public.categories(id) ON DELETE SET NULL;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'categories_parent_not_self_check'
          AND conrelid = 'public.categories'::regclass
    ) THEN
        ALTER TABLE public.categories
            ADD CONSTRAINT categories_parent_not_self_check
            CHECK (parent_id IS NULL OR parent_id <> id);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_categories_parent_id
    ON public.categories (parent_id);

-- ------------------------------------------------------------------------------
-- 2. L3: Set-based batch stock reservation helper (1 round-trip per checkout)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.reserve_products_stock_batch(
    p_product_ids uuid[],
    p_quantities integer[]
)
RETURNS TABLE (
    id uuid,
    name text,
    price bigint,
    stock_quantity integer,
    reserved_quantity integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_item record;
BEGIN
    IF p_product_ids IS NULL
       OR p_quantities IS NULL
       OR cardinality(p_product_ids) = 0
       OR cardinality(p_product_ids) <> cardinality(p_quantities) THEN
        RAISE EXCEPTION 'Invalid reservation quantity';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM unnest(p_product_ids, p_quantities) AS req(product_id, qty)
        WHERE req.product_id IS NULL OR req.qty IS NULL OR req.qty <= 0
    ) THEN
        RAISE EXCEPTION 'Invalid reservation quantity';
    END IF;

    -- 1. Lock all target products in one deterministic UUID-ordered pass (prevents deadlocks 40P01)
    PERFORM p.id
    FROM public.products p
    WHERE p.id = ANY(p_product_ids)
    ORDER BY p.id ASC
    FOR UPDATE;

    -- 2. Validate availability, max_per_order, and stock for every aggregated item
    FOR v_item IN
        SELECT
            req.product_id,
            req.total_qty,
            p.id AS found_id,
            p.name AS product_name,
            p.is_active,
            p.max_per_order,
            p.stock_quantity AS current_stock
        FROM (
            SELECT product_id, SUM(qty)::bigint AS total_qty
            FROM unnest(p_product_ids, p_quantities) AS u(product_id, qty)
            GROUP BY product_id
        ) req
        LEFT JOIN public.products p ON p.id = req.product_id
        ORDER BY req.product_id ASC
    LOOP
        IF v_item.total_qty <= 0 OR v_item.total_qty > 2147483647 THEN
            RAISE EXCEPTION 'Invalid reservation quantity';
        END IF;

        IF v_item.found_id IS NULL OR v_item.is_active IS NOT TRUE THEN
            RAISE EXCEPTION 'One or more items in your cart are no longer available';
        END IF;

        IF v_item.max_per_order IS NOT NULL AND v_item.total_qty > v_item.max_per_order THEN
            RAISE EXCEPTION 'Item "%" exceeds the maximum quantity per order (%)', v_item.product_name, v_item.max_per_order;
        END IF;

        IF v_item.current_stock IS NULL OR v_item.current_stock < v_item.total_qty THEN
            RAISE EXCEPTION 'Item "%" is out of stock', v_item.product_name;
        END IF;
    END LOOP;

    -- 3. Atomically decrement all validated items in a single set-based UPDATE
    RETURN QUERY
    WITH aggregated AS (
        SELECT product_id, SUM(qty)::integer AS total_qty
        FROM unnest(p_product_ids, p_quantities) AS u(product_id, qty)
        GROUP BY product_id
    ),
    updated AS (
        UPDATE public.products p
        SET stock_quantity = p.stock_quantity - a.total_qty
        FROM aggregated a
        WHERE p.id = a.product_id
        RETURNING p.id, p.name::text, p.price, p.stock_quantity, a.total_qty
    )
    SELECT u.id, u.name, u.price, u.stock_quantity, u.total_qty
    FROM updated u
    ORDER BY u.id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_products_stock_batch(uuid[], integer[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_products_stock_batch(uuid[], integer[]) TO storefront_rls, postgres;

-- ------------------------------------------------------------------------------
-- 3. L3: Refresh planner statistics across all application tables
-- ------------------------------------------------------------------------------
ANALYZE public.products;
ANALYZE public.categories;
ANALYZE public.customers;
ANALYZE public.customer_profiles;
ANALYZE public.orders;
ANALYZE public.order_items;
ANALYZE public.cart_items;
ANALYZE public.inventory_reservations;
ANALYZE public.stripe_events;
ANALYZE public.staff_users;
ANALYZE public.staff_audit_logs;

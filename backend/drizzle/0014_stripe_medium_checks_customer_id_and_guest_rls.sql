-- ==============================================================================
-- 0014: DB CHECK CONSTRAINTS, STRIPE CUSTOMER MAPPING & NON-BYPASS GUEST RLS
--       (M2, M6, M7)
-- ==============================================================================
-- 1. Enforce remaining non-negative / positive CHECK constraints & NOT NULL
--    alignment on products, order_items, and cart_items (M6).
-- 2. Add customers.stripe_customer_id (unique) for Stripe Radar & saved-card
--    readiness (M2).
-- 3. Scope guest checkout strictly under storefront_rls (NOBYPASSRLS) using a
--    transaction-local `request.guest_checkout_order_id` GUC so guest checkout
--    never runs as the superuser/owner role and can only access its own new order (M7).

-- 1. Products, order_items, cart_items integrity constraints (M6)
UPDATE public.products SET stock_quantity = 0 WHERE stock_quantity IS NULL;
ALTER TABLE public.products
    ALTER COLUMN stock_quantity SET DEFAULT 0,
    ALTER COLUMN stock_quantity SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'products_price_non_negative_check'
          AND conrelid = 'public.products'::regclass
    ) THEN
        ALTER TABLE public.products
            ADD CONSTRAINT products_price_non_negative_check CHECK (price >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'products_stock_non_negative_check'
          AND conrelid = 'public.products'::regclass
    ) THEN
        ALTER TABLE public.products
            ADD CONSTRAINT products_stock_non_negative_check CHECK (stock_quantity >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'order_items_quantity_positive_check'
          AND conrelid = 'public.order_items'::regclass
    ) THEN
        ALTER TABLE public.order_items
            ADD CONSTRAINT order_items_quantity_positive_check CHECK (quantity > 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'order_items_price_non_negative_check'
          AND conrelid = 'public.order_items'::regclass
    ) THEN
        ALTER TABLE public.order_items
            ADD CONSTRAINT order_items_price_non_negative_check CHECK (price_at_purchase >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'cart_items_quantity_positive_check'
          AND conrelid = 'public.cart_items'::regclass
    ) THEN
        ALTER TABLE public.cart_items
            ADD CONSTRAINT cart_items_quantity_positive_check CHECK (quantity > 0);
    END IF;
END
$$;

-- 2. Stripe Customer mapping on customers (M2)
ALTER TABLE public.customers
    ADD COLUMN IF NOT EXISTS stripe_customer_id varchar(255);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'customers_stripe_customer_id_unique'
          AND conrelid = 'public.customers'::regclass
    ) THEN
        ALTER TABLE public.customers
            ADD CONSTRAINT customers_stripe_customer_id_unique UNIQUE (stripe_customer_id);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_customers_stripe_customer_id
    ON public.customers (stripe_customer_id)
    WHERE stripe_customer_id IS NOT NULL;

-- 3. Scoped non-bypass RLS policies for guest_checkout transactions (M7)
-- Uses transaction-local `request.guest_checkout_order_id` so guest checkout can ONLY
-- insert/select the single freshly generated order_id with customer_id IS NULL.
DROP POLICY IF EXISTS "orders_select_policy" ON public.orders;
CREATE POLICY "orders_select_policy" ON public.orders FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'guest_checkout'
        AND customer_id IS NULL
        AND id = NULLIF((SELECT current_setting('request.guest_checkout_order_id', true)), '')::uuid
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

DROP POLICY IF EXISTS "orders_insert_policy" ON public.orders;
CREATE POLICY "orders_insert_policy" ON public.orders FOR INSERT
WITH CHECK (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'guest_checkout'
        AND customer_id IS NULL
        AND id = NULLIF((SELECT current_setting('request.guest_checkout_order_id', true)), '')::uuid
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

DROP POLICY IF EXISTS "order_items_insert_policy" ON public.order_items;
CREATE POLICY "order_items_insert_policy" ON public.order_items FOR INSERT
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.orders
        WHERE orders.id = order_items.order_id
          AND orders.customer_id = (SELECT auth.uid())
          AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'guest_checkout'
        AND order_id = NULLIF((SELECT current_setting('request.guest_checkout_order_id', true)), '')::uuid
        AND EXISTS (
            SELECT 1 FROM public.orders
            WHERE orders.id = order_items.order_id
              AND orders.customer_id IS NULL
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

DROP POLICY IF EXISTS "inventory_reservations_select_policy" ON public.inventory_reservations;
CREATE POLICY "inventory_reservations_select_policy" ON public.inventory_reservations FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'guest_checkout'
        AND customer_id IS NULL
        AND order_id = NULLIF((SELECT current_setting('request.guest_checkout_order_id', true)), '')::uuid
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

DROP POLICY IF EXISTS "inventory_reservations_insert_policy" ON public.inventory_reservations;
CREATE POLICY "inventory_reservations_insert_policy" ON public.inventory_reservations FOR INSERT
WITH CHECK (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND customer_id = (SELECT auth.uid())
        AND EXISTS (
            SELECT 1 FROM public.orders
            WHERE orders.id = inventory_reservations.order_id
              AND orders.customer_id = (SELECT auth.uid())
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'guest_checkout'
        AND customer_id IS NULL
        AND order_id = NULLIF((SELECT current_setting('request.guest_checkout_order_id', true)), '')::uuid
        AND EXISTS (
            SELECT 1 FROM public.orders
            WHERE orders.id = inventory_reservations.order_id
              AND orders.customer_id IS NULL
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

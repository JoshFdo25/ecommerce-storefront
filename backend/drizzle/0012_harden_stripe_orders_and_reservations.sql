-- ==============================================================================
-- 0012: HARDEN STRIPE ORDERS & INVENTORY RESERVATIONS (C1, C2, C4, C5, C7)
-- ==============================================================================
-- 1. Link every inventory_reservation strictly to an order_id (eliminating guest
--    and multi-checkout reservation collisions) with a covering FK index and a
--    partial index for the 1-minute expiry sweeper.
-- 2. Add payment lifecycle columns on orders (currency, payment_status,
--    stripe_charge_id, refunded_amount, paid_at, cancelled_at, updated_at) so
--    unpaid pending checkouts, async payments, refunds, and disputes are tracked
--    accurately and excluded from paid revenue analytics.
-- 3. Enforce non-negative / positive CHECK constraints on orders and reservations.

-- 1. Link inventory_reservations -> orders
ALTER TABLE public.inventory_reservations
    ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES public.orders(id) ON DELETE CASCADE;

-- Clean any legacy unlinked reservations before enforcing NOT NULL
DELETE FROM public.inventory_reservations WHERE order_id IS NULL;

ALTER TABLE public.inventory_reservations
    ALTER COLUMN order_id SET NOT NULL,
    ALTER COLUMN product_id SET NOT NULL,
    ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'inventory_reservations_quantity_positive_check'
          AND conrelid = 'public.inventory_reservations'::regclass
    ) THEN
        ALTER TABLE public.inventory_reservations
            ADD CONSTRAINT inventory_reservations_quantity_positive_check CHECK (quantity > 0);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_inventory_reservations_order_id
    ON public.inventory_reservations (order_id);

CREATE INDEX IF NOT EXISTS idx_inventory_reservations_active_expiry
    ON public.inventory_reservations (expires_at)
    WHERE status = 'reserved';

-- Tighten customer INSERT RLS policy on inventory_reservations to also verify order ownership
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
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

-- 2. Add payment lifecycle tracking columns to orders
ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS currency varchar(10) NOT NULL DEFAULT 'usd',
    ADD COLUMN IF NOT EXISTS payment_status varchar(32) NOT NULL DEFAULT 'unpaid',
    ADD COLUMN IF NOT EXISTS stripe_charge_id varchar(255),
    ADD COLUMN IF NOT EXISTS refunded_amount bigint NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS paid_at timestamp with time zone,
    ADD COLUMN IF NOT EXISTS cancelled_at timestamp with time zone,
    ADD COLUMN IF NOT EXISTS updated_at timestamp with time zone NOT NULL DEFAULT now();

-- Backfill existing paid/cancelled orders safely if any exist
UPDATE public.orders
SET status = 'pending'
WHERE status IS NULL;

UPDATE public.orders
SET payment_status = 'paid',
    paid_at = COALESCE(paid_at, created_at)
WHERE status IN ('processing', 'shipped', 'delivered')
  AND payment_status = 'unpaid';

UPDATE public.orders
SET payment_status = 'canceled',
    cancelled_at = COALESCE(cancelled_at, created_at)
WHERE status = 'cancelled'
  AND payment_status = 'unpaid';

ALTER TABLE public.orders
    ALTER COLUMN status SET DEFAULT 'pending',
    ALTER COLUMN status SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'orders_total_amount_non_negative_check'
          AND conrelid = 'public.orders'::regclass
    ) THEN
        ALTER TABLE public.orders
            ADD CONSTRAINT orders_total_amount_non_negative_check CHECK (total_amount >= 0);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'orders_refunded_amount_bounds_check'
          AND conrelid = 'public.orders'::regclass
    ) THEN
        ALTER TABLE public.orders
            ADD CONSTRAINT orders_refunded_amount_bounds_check
            CHECK (refunded_amount >= 0 AND refunded_amount <= total_amount);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'orders_payment_status_check'
          AND conrelid = 'public.orders'::regclass
    ) THEN
        ALTER TABLE public.orders
            ADD CONSTRAINT orders_payment_status_check
            CHECK (payment_status IN (
                'unpaid',
                'processing',
                'paid',
                'failed',
                'canceled',
                'partially_refunded',
                'refunded',
                'disputed',
                'refund_required'
            ));
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_orders_payment_status
    ON public.orders (payment_status);

CREATE INDEX IF NOT EXISTS idx_orders_stripe_charge_id
    ON public.orders (stripe_charge_id)
    WHERE stripe_charge_id IS NOT NULL;

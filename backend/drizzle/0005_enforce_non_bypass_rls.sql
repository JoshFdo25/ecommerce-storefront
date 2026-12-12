-- ==============================================================================
-- 0005: ENFORCE NON-BYPASS RLS VIA DEDICATED INTERNAL ROLE (storefront_rls)
-- ==============================================================================
-- Creates a NOLOGIN, NOBYPASSRLS role that the Express backend assumes per
-- transaction (SET LOCAL ROLE storefront_rls) inside withCustomerTransaction()
-- and withStaffTransaction(), so PostgreSQL RLS policies are genuinely enforced
-- without re-opening public Supabase PostgREST roles (anon / authenticated).

-- 1. Dedicated internal non-bypass role
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'storefront_rls') THEN
        CREATE ROLE storefront_rls NOLOGIN NOBYPASSRLS;
    ELSE
        ALTER ROLE storefront_rls NOLOGIN NOBYPASSRLS;
    END IF;
END
$$;

GRANT storefront_rls TO postgres;

-- 2. Least-privilege schema & DML grants (no DDL, no TRUNCATE, no PostgREST exposure)
GRANT USAGE ON SCHEMA public, auth TO storefront_rls;
GRANT EXECUTE ON FUNCTION auth.uid() TO storefront_rls;

GRANT SELECT, INSERT, UPDATE, DELETE ON
    public.cart_items,
    public.orders,
    public.order_items,
    public.customer_profiles,
    public.products,
    public.categories,
    public.inventory_reservations
TO storefront_rls;

GRANT SELECT ON public.customers, public.staff_users TO storefront_rls;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO storefront_rls;

-- 3. Non-recursive SECURITY DEFINER helpers for staff/admin RLS policies
CREATE OR REPLACE FUNCTION public.is_active_staff(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.staff_users
        WHERE id = p_uid AND is_active = true
    );
$$;

CREATE OR REPLACE FUNCTION public.is_active_admin(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.staff_users
        WHERE id = p_uid AND role = 'admin' AND is_active = true
    );
$$;

REVOKE ALL ON FUNCTION public.is_active_staff(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_active_admin(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_active_staff(uuid) TO storefront_rls, postgres;
GRANT EXECUTE ON FUNCTION public.is_active_admin(uuid) TO storefront_rls, postgres;

-- 4. Scoped atomic stock reservation function for customer checkout under NOBYPASSRLS
-- Allows checkout to atomically lock & decrement product stock without granting
-- arbitrary UPDATE permissions on public.products to customer transactions.
CREATE OR REPLACE FUNCTION public.reserve_product_stock(p_product_id uuid, p_quantity integer)
RETURNS TABLE (
    id uuid,
    name text,
    price integer,
    stock_quantity integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_product record;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Invalid reservation quantity';
    END IF;

    SELECT p.id, p.name, p.price, p.stock_quantity
    INTO v_product
    FROM public.products p
    WHERE p.id = p_product_id AND p.is_active = true
    FOR UPDATE;

    IF NOT FOUND OR v_product.stock_quantity < p_quantity THEN
        RAISE EXCEPTION 'Item % is out of stock', p_product_id;
    END IF;

    UPDATE public.products p
    SET stock_quantity = p.stock_quantity - p_quantity
    WHERE p.id = p_product_id
    RETURNING p.id, p.name, p.price, p.stock_quantity
    INTO id, name, price, stock_quantity;

    RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_product_stock(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reserve_product_stock(uuid, integer) TO storefront_rls, postgres;

-- 5. Update staff RLS policies to use non-recursive SECURITY DEFINER helpers
-- (Prevents 42P17 infinite recursion on staff_users under NOBYPASSRLS)
DROP POLICY IF EXISTS "products_select_policy" ON public.products;
DROP POLICY IF EXISTS "products_staff_insert" ON public.products;
DROP POLICY IF EXISTS "products_staff_update" ON public.products;
DROP POLICY IF EXISTS "products_staff_delete" ON public.products;

CREATE POLICY "products_select_policy" ON public.products FOR SELECT
USING (
    is_active = true
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

CREATE POLICY "products_staff_insert" ON public.products FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "products_staff_update" ON public.products FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "products_staff_delete" ON public.products FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

DROP POLICY IF EXISTS "customers_select_policy" ON public.customers;
CREATE POLICY "customers_select_policy" ON public.customers FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        AND id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

DROP POLICY IF EXISTS "customer_profiles_select_policy" ON public.customer_profiles;
CREATE POLICY "customer_profiles_select_policy" ON public.customer_profiles FOR SELECT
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

DROP POLICY IF EXISTS "staff_users_select_policy" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_admin_insert" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_admin_update" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_admin_delete" ON public.staff_users;

CREATE POLICY "staff_users_select_policy" ON public.staff_users FOR SELECT
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND (
        id = (SELECT auth.uid())
        OR public.is_active_admin((SELECT auth.uid()))
    )
);

CREATE POLICY "staff_users_admin_insert" ON public.staff_users FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
);

CREATE POLICY "staff_users_admin_update" ON public.staff_users FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
);

CREATE POLICY "staff_users_admin_delete" ON public.staff_users FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_admin((SELECT auth.uid()))
);

DROP POLICY IF EXISTS "orders_select_policy" ON public.orders;
DROP POLICY IF EXISTS "orders_insert_policy" ON public.orders;
DROP POLICY IF EXISTS "orders_staff_update" ON public.orders;
DROP POLICY IF EXISTS "orders_staff_delete" ON public.orders;

CREATE POLICY "orders_select_policy" ON public.orders FOR SELECT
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

CREATE POLICY "orders_insert_policy" ON public.orders FOR INSERT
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

CREATE POLICY "orders_staff_update" ON public.orders FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "orders_staff_delete" ON public.orders FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

DROP POLICY IF EXISTS "order_items_select_policy" ON public.order_items;
DROP POLICY IF EXISTS "order_items_insert_policy" ON public.order_items;
DROP POLICY IF EXISTS "order_items_staff_update" ON public.order_items;
DROP POLICY IF EXISTS "order_items_staff_delete" ON public.order_items;

CREATE POLICY "order_items_select_policy" ON public.order_items FOR SELECT
USING (
    EXISTS (
        SELECT 1 FROM public.orders
        WHERE orders.id = order_items.order_id
          AND orders.customer_id = (SELECT auth.uid())
          AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

CREATE POLICY "order_items_insert_policy" ON public.order_items FOR INSERT
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.orders
        WHERE orders.id = order_items.order_id
          AND orders.customer_id = (SELECT auth.uid())
          AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND public.is_active_staff((SELECT auth.uid()))
    )
);

CREATE POLICY "order_items_staff_update" ON public.order_items FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

CREATE POLICY "order_items_staff_delete" ON public.order_items FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND public.is_active_staff((SELECT auth.uid()))
);

import { Pool } from 'pg';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../.env.local') });

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

const sql = `
-- ============================================================================
-- 1. SECURITY REMEDIATION
-- ============================================================================

CREATE OR REPLACE FUNCTION public.products_search_vector_update() 
RETURNS trigger 
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('english', coalesce(NEW.name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(NEW.description, '')), 'B');
  RETURN NEW;
END;
$$;

CREATE SCHEMA IF NOT EXISTS extensions;
ALTER EXTENSION pg_trgm SET SCHEMA extensions;
GRANT USAGE ON SCHEMA extensions TO postgres, anon, authenticated, service_role;
ALTER DATABASE postgres SET search_path TO "$user", public, extensions;

-- ============================================================================
-- 2. COVERING INDEXES
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_cart_items_product_id ON public.cart_items(product_id);
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_product_id ON public.inventory_reservations(product_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON public.order_items(product_id);

-- ============================================================================
-- 3. RLS REFACTORING WITH CLEAN INITPLAN
-- ============================================================================

-- Table: products
DROP POLICY IF EXISTS "Public can view active products" ON public.products;
DROP POLICY IF EXISTS "Staff can manage products" ON public.products;
DROP POLICY IF EXISTS "Managers and Admins can manage products" ON public.products;
DROP POLICY IF EXISTS "products_select_policy" ON public.products;
DROP POLICY IF EXISTS "products_staff_insert" ON public.products;
DROP POLICY IF EXISTS "products_staff_update" ON public.products;
DROP POLICY IF EXISTS "products_staff_delete" ON public.products;

CREATE POLICY "products_select_policy" ON public.products FOR SELECT
USING (
    is_active = true 
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "products_staff_insert" ON public.products FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "products_staff_update" ON public.products FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "products_staff_delete" ON public.products FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

-- Table: customers
DROP POLICY IF EXISTS "Customers view own record" ON public.customers;
DROP POLICY IF EXISTS "Staff view customers" ON public.customers;
DROP POLICY IF EXISTS "customers_select_policy" ON public.customers;

CREATE POLICY "customers_select_policy" ON public.customers FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
        AND id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

-- Table: customer_profiles
DROP POLICY IF EXISTS "Customers manage own profile" ON public.customer_profiles;
DROP POLICY IF EXISTS "Staff view all customer profiles" ON public.customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_select_policy" ON public.customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_insert_policy" ON public.customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_update_policy" ON public.customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_delete_policy" ON public.customer_profiles;

CREATE POLICY "customer_profiles_select_policy" ON public.customer_profiles FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "customer_profiles_insert_policy" ON public.customer_profiles FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

CREATE POLICY "customer_profiles_update_policy" ON public.customer_profiles FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

CREATE POLICY "customer_profiles_delete_policy" ON public.customer_profiles FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

-- Table: staff_users
DROP POLICY IF EXISTS "Staff view own profile" ON public.staff_users;
DROP POLICY IF EXISTS "Admins manage all staff" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_select_policy" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_admin_insert" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_admin_update" ON public.staff_users;
DROP POLICY IF EXISTS "staff_users_admin_delete" ON public.staff_users;

CREATE POLICY "staff_users_select_policy" ON public.staff_users FOR SELECT
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND (
        id = (SELECT auth.uid())
        OR EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
    )
);

CREATE POLICY "staff_users_admin_insert" ON public.staff_users FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
);

CREATE POLICY "staff_users_admin_update" ON public.staff_users FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
);

CREATE POLICY "staff_users_admin_delete" ON public.staff_users FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
);

-- Table: cart_items
DROP POLICY IF EXISTS "Users can manage own cart" ON public.cart_items;
DROP POLICY IF EXISTS "Customers manage own cart" ON public.cart_items;
DROP POLICY IF EXISTS "cart_items_policy" ON public.cart_items;

CREATE POLICY "cart_items_policy" ON public.cart_items FOR ALL
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

-- Table: orders
DROP POLICY IF EXISTS "Users can view own orders" ON public.orders;
DROP POLICY IF EXISTS "Customers view own orders" ON public.orders;
DROP POLICY IF EXISTS "Users can insert own orders" ON public.orders;
DROP POLICY IF EXISTS "Customers insert own orders" ON public.orders;
DROP POLICY IF EXISTS "Managers can manage all orders" ON public.orders;
DROP POLICY IF EXISTS "Staff manage all orders" ON public.orders;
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
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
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
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "orders_staff_update" ON public.orders FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "orders_staff_delete" ON public.orders FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

-- Table: order_items
DROP POLICY IF EXISTS "Users can view own order items" ON public.order_items;
DROP POLICY IF EXISTS "Customers view own order items" ON public.order_items;
DROP POLICY IF EXISTS "Users can insert own order items" ON public.order_items;
DROP POLICY IF EXISTS "Customers insert own order items" ON public.order_items;
DROP POLICY IF EXISTS "Managers can manage all order items" ON public.order_items;
DROP POLICY IF EXISTS "Staff manage all order items" ON public.order_items;
DROP POLICY IF EXISTS "order_items_select_policy" ON public.order_items;
DROP POLICY IF EXISTS "order_items_insert_policy" ON public.order_items;
DROP POLICY IF EXISTS "order_items_staff_update" ON public.order_items;
DROP POLICY IF EXISTS "order_items_staff_delete" ON public.order_items;

CREATE POLICY "order_items_select_policy" ON public.order_items FOR SELECT
USING (
    (
        EXISTS (
            SELECT 1 FROM public.orders 
            WHERE orders.id = order_items.order_id 
              AND orders.customer_id = (SELECT auth.uid())
              AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "order_items_insert_policy" ON public.order_items FOR INSERT
WITH CHECK (
    (
        EXISTS (
            SELECT 1 FROM public.orders 
            WHERE orders.id = order_items.order_id 
              AND orders.customer_id = (SELECT auth.uid())
              AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "order_items_staff_update" ON public.order_items FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "order_items_staff_delete" ON public.order_items FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM public.staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);
`;

async function applyRemediation() {
  try {
    console.log("Applying complete clean InitPlan RLS policies...");
    await pool.query(sql);
    console.log("✅ Complete remediation applied successfully!");
  } catch (err) {
    console.error("❌ Remediation failed:", err);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

applyRemediation();


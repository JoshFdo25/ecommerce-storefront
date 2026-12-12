-- ==============================================================================
-- ROW-LEVEL SECURITY & FOREIGN KEY INDEXES (Entity Separation Model)
-- Note: Also apply 0005_enforce_non_bypass_rls.sql for storefront_rls role &
-- SECURITY DEFINER helpers (is_active_staff / is_active_admin / reserve_product_stock).
-- ==============================================================================

-- 1. Foreign Key Indexes for Performance
CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_customer_id ON cart_items(customer_id);
CREATE INDEX IF NOT EXISTS idx_cart_items_product_id ON cart_items(product_id);
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_customer_id ON inventory_reservations(customer_id);
CREATE INDEX IF NOT EXISTS idx_inventory_reservations_product_id ON inventory_reservations(product_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON order_items(product_id);
CREATE INDEX IF NOT EXISTS idx_products_category_id ON products(category_id);

-- 2. Enable Row-Level Security on all sensitive tables
ALTER TABLE staff_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customer_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE cart_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;

-- ==========================================
-- 3. PRODUCTS POLICIES
-- ==========================================
DROP POLICY IF EXISTS "Public can view active products" ON products;
DROP POLICY IF EXISTS "Staff can manage products" ON products;
DROP POLICY IF EXISTS "Managers and Admins can manage products" ON products;
DROP POLICY IF EXISTS "products_select_policy" ON products;
DROP POLICY IF EXISTS "products_staff_insert" ON products;
DROP POLICY IF EXISTS "products_staff_update" ON products;
DROP POLICY IF EXISTS "products_staff_delete" ON products;

CREATE POLICY "products_select_policy" ON products FOR SELECT
USING (
    is_active = true 
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "products_staff_insert" ON products FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "products_staff_update" ON products FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "products_staff_delete" ON products FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

-- ==========================================
-- 4. CUSTOMERS & CUSTOMER PROFILES POLICIES
-- ==========================================
DROP POLICY IF EXISTS "Customers view own record" ON customers;
DROP POLICY IF EXISTS "Staff view customers" ON customers;
DROP POLICY IF EXISTS "customers_select_policy" ON customers;

CREATE POLICY "customers_select_policy" ON customers FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
        AND id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

DROP POLICY IF EXISTS "Customers manage own profile" ON customer_profiles;
DROP POLICY IF EXISTS "Staff view all customer profiles" ON customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_select_policy" ON customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_insert_policy" ON customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_update_policy" ON customer_profiles;
DROP POLICY IF EXISTS "customer_profiles_delete_policy" ON customer_profiles;

CREATE POLICY "customer_profiles_select_policy" ON customer_profiles FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "customer_profiles_insert_policy" ON customer_profiles FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

CREATE POLICY "customer_profiles_update_policy" ON customer_profiles FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

CREATE POLICY "customer_profiles_delete_policy" ON customer_profiles FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

-- ==========================================
-- 5. STAFF USERS POLICIES
-- ==========================================
DROP POLICY IF EXISTS "Staff view own profile" ON staff_users;
DROP POLICY IF EXISTS "Admins manage all staff" ON staff_users;
DROP POLICY IF EXISTS "staff_users_select_policy" ON staff_users;
DROP POLICY IF EXISTS "staff_users_admin_insert" ON staff_users;
DROP POLICY IF EXISTS "staff_users_admin_update" ON staff_users;
DROP POLICY IF EXISTS "staff_users_admin_delete" ON staff_users;

CREATE POLICY "staff_users_select_policy" ON staff_users FOR SELECT
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND (
        id = (SELECT auth.uid())
        OR EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
    )
);

CREATE POLICY "staff_users_admin_insert" ON staff_users FOR INSERT
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
);

CREATE POLICY "staff_users_admin_update" ON staff_users FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
);

CREATE POLICY "staff_users_admin_delete" ON staff_users FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff'
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND role = 'admin' AND is_active = true)
);

-- ==========================================
-- 6. CART ITEMS POLICIES
-- ==========================================
DROP POLICY IF EXISTS "Users can manage own cart" ON cart_items;
DROP POLICY IF EXISTS "Customers manage own cart" ON cart_items;
DROP POLICY IF EXISTS "cart_items_policy" ON cart_items;

CREATE POLICY "cart_items_policy" ON cart_items FOR ALL
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
    AND customer_id = (SELECT auth.uid())
);

-- ==========================================
-- 7. ORDERS POLICIES
-- ==========================================
DROP POLICY IF EXISTS "Users can view own orders" ON orders;
DROP POLICY IF EXISTS "Customers view own orders" ON orders;
DROP POLICY IF EXISTS "Users can insert own orders" ON orders;
DROP POLICY IF EXISTS "Customers insert own orders" ON orders;
DROP POLICY IF EXISTS "Managers can manage all orders" ON orders;
DROP POLICY IF EXISTS "Staff manage all orders" ON orders;
DROP POLICY IF EXISTS "orders_select_policy" ON orders;
DROP POLICY IF EXISTS "orders_insert_policy" ON orders;
DROP POLICY IF EXISTS "orders_staff_update" ON orders;
DROP POLICY IF EXISTS "orders_staff_delete" ON orders;

CREATE POLICY "orders_select_policy" ON orders FOR SELECT
USING (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "orders_insert_policy" ON orders FOR INSERT
WITH CHECK (
    (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer' 
        AND customer_id = (SELECT auth.uid())
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "orders_staff_update" ON orders FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "orders_staff_delete" ON orders FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

-- ==========================================
-- 8. ORDER ITEMS POLICIES
-- ==========================================
DROP POLICY IF EXISTS "Users can view own order items" ON order_items;
DROP POLICY IF EXISTS "Customers view own order items" ON order_items;
DROP POLICY IF EXISTS "Users can insert own order items" ON order_items;
DROP POLICY IF EXISTS "Customers insert own order items" ON order_items;
DROP POLICY IF EXISTS "Managers can manage all order items" ON order_items;
DROP POLICY IF EXISTS "Staff manage all order items" ON order_items;
DROP POLICY IF EXISTS "order_items_select_policy" ON order_items;
DROP POLICY IF EXISTS "order_items_insert_policy" ON order_items;
DROP POLICY IF EXISTS "order_items_staff_update" ON order_items;
DROP POLICY IF EXISTS "order_items_staff_delete" ON order_items;

CREATE POLICY "order_items_select_policy" ON order_items FOR SELECT
USING (
    (
        EXISTS (
            SELECT 1 FROM orders 
            WHERE orders.id = order_items.order_id 
              AND orders.customer_id = (SELECT auth.uid())
              AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "order_items_insert_policy" ON order_items FOR INSERT
WITH CHECK (
    (
        EXISTS (
            SELECT 1 FROM orders 
            WHERE orders.id = order_items.order_id 
              AND orders.customer_id = (SELECT auth.uid())
              AND (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'customer'
        )
    )
    OR (
        (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
        AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
    )
);

CREATE POLICY "order_items_staff_update" ON order_items FOR UPDATE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
)
WITH CHECK (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

CREATE POLICY "order_items_staff_delete" ON order_items FOR DELETE
USING (
    (SELECT current_setting('request.jwt.claim.entity_type', true)) = 'staff' 
    AND EXISTS (SELECT 1 FROM staff_users WHERE id = (SELECT auth.uid()) AND is_active = true)
);

import { db } from './index';
import { sql } from 'drizzle-orm';
import bcrypt from 'bcrypt';
import { redisClient } from '../lib/redis';

async function runCleanSlateMigration() {
    console.log("=== Starting Entity Separation Clean Slate Migration ===");

    try {
        // STEP 1: Purge transactional and legacy user tables
        console.log("1. Purging legacy transactional & user tables (Preserving categories & products)...");
        await db.execute(sql`
            TRUNCATE TABLE order_items CASCADE;
            TRUNCATE TABLE orders CASCADE;
            TRUNCATE TABLE cart_items CASCADE;
            TRUNCATE TABLE inventory_reservations CASCADE;
            DROP TABLE IF EXISTS user_profiles CASCADE;
            DROP TABLE IF EXISTS users CASCADE;
            DROP TYPE IF EXISTS user_role CASCADE;
        `);
        console.log("   Legacy user and order tables cleaned.");

        // STEP 2: Create staff_role enum and staff_users table
        console.log("2. Creating staff_role enum and staff_users table...");
        await db.execute(sql`
            DO $$ BEGIN
                CREATE TYPE staff_role AS ENUM ('manager', 'admin');
            EXCEPTION
                WHEN duplicate_object THEN null;
            END $$;

            CREATE TABLE IF NOT EXISTS staff_users (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                email VARCHAR(255) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                role staff_role NOT NULL DEFAULT 'manager',
                permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
                first_name VARCHAR(100),
                last_name VARCHAR(100),
                avatar_url VARCHAR(255),
                is_active BOOLEAN NOT NULL DEFAULT true,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );
        `);
        console.log("   staff_users table created.");

        // STEP 3: Create customers and customer_profiles tables
        console.log("3. Creating customers and customer_profiles tables...");
        await db.execute(sql`
            CREATE TABLE IF NOT EXISTS customers (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                email VARCHAR(255) UNIQUE NOT NULL,
                password_hash VARCHAR(255) NOT NULL,
                is_active BOOLEAN NOT NULL DEFAULT true,
                is_deleted BOOLEAN NOT NULL DEFAULT false,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );

            CREATE TABLE IF NOT EXISTS customer_profiles (
                id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
                customer_id UUID UNIQUE NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
                first_name VARCHAR(100),
                last_name VARCHAR(100),
                phone VARCHAR(50),
                avatar_url VARCHAR(255),
                shipping_address JSONB,
                created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
                updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
            );
        `);
        console.log("   customers and customer_profiles tables created.");

        // STEP 4: Re-align Foreign Keys in Commerce Tables (Cart, Orders, Reservations)
        console.log("4. Aligning Foreign Keys to customers table...");
        await db.execute(sql`
            -- 4.1 cart_items
            ALTER TABLE cart_items DROP CONSTRAINT IF EXISTS cart_items_user_id_users_id_fk;
            ALTER TABLE cart_items DROP CONSTRAINT IF EXISTS cart_items_user_id_product_id_unique;
            
            DO $$ BEGIN
                ALTER TABLE cart_items RENAME COLUMN user_id TO customer_id;
            EXCEPTION
                WHEN undefined_column THEN null;
            END $$;

            ALTER TABLE cart_items DROP CONSTRAINT IF EXISTS cart_items_customer_id_customers_id_fk;
            ALTER TABLE cart_items DROP CONSTRAINT IF EXISTS cart_items_customer_id_product_id_unique;

            ALTER TABLE cart_items 
                ADD CONSTRAINT cart_items_customer_id_customers_id_fk 
                FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE;

            ALTER TABLE cart_items 
                ADD CONSTRAINT cart_items_customer_id_product_id_unique 
                UNIQUE (customer_id, product_id);

            -- 4.2 orders
            ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_user_id_users_id_fk;
            
            DO $$ BEGIN
                ALTER TABLE orders RENAME COLUMN user_id TO customer_id;
            EXCEPTION
                WHEN undefined_column THEN null;
            END $$;

            ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_customer_id_customers_id_fk;

            ALTER TABLE orders 
                ADD CONSTRAINT orders_customer_id_customers_id_fk 
                FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;

            -- 4.3 inventory_reservations
            ALTER TABLE inventory_reservations DROP CONSTRAINT IF EXISTS inventory_reservations_user_id_users_id_fk;
            
            DO $$ BEGIN
                ALTER TABLE inventory_reservations RENAME COLUMN user_id TO customer_id;
            EXCEPTION
                WHEN undefined_column THEN null;
            END $$;

            ALTER TABLE inventory_reservations DROP CONSTRAINT IF EXISTS inventory_reservations_customer_id_customers_id_fk;

            ALTER TABLE inventory_reservations 
                ADD CONSTRAINT inventory_reservations_customer_id_customers_id_fk 
                FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL;
        `);
        console.log("   Foreign keys realigned to customers(id).");

        // STEP 5: Indexes
        console.log("5. Re-creating indexes for customer_id and foreign keys...");
        await db.execute(sql`
            DROP INDEX IF EXISTS idx_orders_user_id;
            DROP INDEX IF EXISTS idx_cart_items_user_id;

            CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON orders(customer_id);
            CREATE INDEX IF NOT EXISTS idx_cart_items_customer_id ON cart_items(customer_id);
            CREATE INDEX IF NOT EXISTS idx_cart_items_product_id ON cart_items(product_id);
            CREATE INDEX IF NOT EXISTS idx_inventory_reservations_customer_id ON inventory_reservations(customer_id);
            CREATE INDEX IF NOT EXISTS idx_inventory_reservations_product_id ON inventory_reservations(product_id);
            CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
            CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON order_items(product_id);
            CREATE INDEX IF NOT EXISTS idx_staff_users_role_active ON staff_users(role, is_active);
        `);
        console.log("   Performance indexes created.");

        // STEP 6: Row-Level Security
        console.log("6. Configuring Row-Level Security (RLS) policies...");
        await db.execute(sql`
            ALTER TABLE staff_users ENABLE ROW LEVEL SECURITY;
            ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
            ALTER TABLE customer_profiles ENABLE ROW LEVEL SECURITY;
            ALTER TABLE products ENABLE ROW LEVEL SECURITY;
            ALTER TABLE cart_items ENABLE ROW LEVEL SECURITY;
            ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
            ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;

            -- Table: products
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

            -- Table: customers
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

            -- Table: customer_profiles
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

            -- Table: staff_users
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

            -- Table: cart_items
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

            -- Table: orders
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

            -- Table: order_items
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
        `);
        console.log("   RLS policies applied.");

        // STEP 7: Seed Initial Admin Account
        console.log("7. Seeding default Admin Account in staff_users...");
        const adminEmail = 'admin@acmestore.com';
        const rawPassword = 'AdminPassword123!';
        const passwordHash = await bcrypt.hash(rawPassword, 12);

        await db.execute(sql`
            INSERT INTO staff_users (email, password_hash, role, first_name, last_name, is_active)
            VALUES (${adminEmail}, ${passwordHash}, 'admin', 'Default', 'Administrator', true)
            ON CONFLICT (email) DO UPDATE 
            SET password_hash = ${passwordHash}, role = 'admin', is_active = true;
        `);
        console.log(`   Admin account provisioned: ${adminEmail} (password: ${rawPassword})`);

        // STEP 8: Redis Cache Flush
        console.log("8. Flushing legacy sessions in Redis...");
        try {
            const keys = await redisClient.keys('*');
            const keysToDelete = keys.filter(k =>
                k.startsWith('pending_user:') ||
                k.startsWith('refresh_session:') ||
                k.startsWith('guest_cart:') ||
                k.startsWith('invite_token:') ||
                k.startsWith('reset_token:')
            );
            if (keysToDelete.length > 0) {
                await redisClient.del(...keysToDelete);
                console.log(`   Deleted ${keysToDelete.length} legacy Redis keys.`);
            } else {
                console.log("   No legacy Redis keys found.");
            }
        } catch (redisErr) {
            console.warn("   Redis key cleanup warning:", redisErr);
        }

        console.log("\n=== Migration Completed Successfully! ===");
        process.exit(0);
    } catch (error) {
        console.error("Migration failed with error:", error);
        process.exit(1);
    }
}

runCleanSlateMigration();

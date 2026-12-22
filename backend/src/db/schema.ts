import { pgTable, pgEnum, uuid, varchar, text, boolean, timestamp, integer, bigint, jsonb, unique, customType, index, type AnyPgColumn } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

export const staffRoleEnum = pgEnum('staff_role', ['manager', 'admin']);
export const orderStatusEnum = pgEnum('order_status', ['pending', 'processing', 'shipped', 'delivered', 'cancelled']);
export const reservationStatusEnum = pgEnum('reservation_status', ['reserved', 'sold', 'released']);

const tsvectorType = customType<{ data: string }>({
    dataType() {
        return 'tsvector';
    },
});

export const staffUsers = pgTable('staff_users', {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 255 }).unique().notNull(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    role: staffRoleEnum('role').default('manager').notNull(),
    permissions: jsonb('permissions').$type<string[]>().default([]).notNull(),
    firstName: varchar('first_name', { length: 100 }),
    lastName: varchar('last_name', { length: 100 }),
    avatarUrl: varchar('avatar_url', { length: 255 }),
    isActive: boolean('is_active').default(true).notNull(),
    totpEnabled: boolean('totp_enabled').default(false).notNull(),
    totpSecretEncrypted: text('totp_secret_encrypted'),
    totpRecoveryCodes: jsonb('totp_recovery_codes').$type<string[]>().default([]).notNull(),
    totpEnabledAt: timestamp('totp_enabled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const customers = pgTable('customers', {
    id: uuid('id').primaryKey().defaultRandom(),
    email: varchar('email', { length: 255 }).unique().notNull(),
    passwordHash: varchar('password_hash', { length: 255 }).notNull(),
    stripeCustomerId: varchar('stripe_customer_id', { length: 255 }).unique(),
    isActive: boolean('is_active').default(true).notNull(),
    isDeleted: boolean('is_deleted').default(false).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const customerProfiles = pgTable('customer_profiles', {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }).notNull().unique(),
    firstName: varchar('first_name', { length: 100 }),
    lastName: varchar('last_name', { length: 100 }),
    phone: varchar('phone', { length: 50 }),
    avatarUrl: varchar('avatar_url', { length: 255 }),
    shippingAddress: jsonb('shipping_address'), // Array of addresses
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const categories = pgTable('categories', {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull(),
    slug: varchar('slug', { length: 100 }).unique().notNull(),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, { onDelete: 'restrict' }),
    imageUrl: varchar('image_url', { length: 255 }),
    attributeTemplate: jsonb('attribute_template').default([]),
    displayOrder: integer('display_order').default(0).notNull(),
    isActive: boolean('is_active').default(true).notNull(),
}, (t) => ({
    parentIdIdx: index('idx_categories_parent_id').on(t.parentId),
}));

export const products = pgTable('products', {
    id: uuid('id').primaryKey().defaultRandom(),
    categoryId: uuid('category_id').references(() => categories.id),
    name: varchar('name', { length: 255 }).notNull(),
    slug: varchar('slug', { length: 255 }).unique().notNull(),
    description: text('description'),
    price: bigint('price', { mode: 'number' }).notNull(), // Minor units (cents), must be >= 0
    stockQuantity: integer('stock_quantity').default(0).notNull(), // Must be >= 0
    maxPerOrder: integer('max_per_order'),
    attributes: jsonb('attributes'),
    attributesNormalized: jsonb('attributes_normalized'),
    images: jsonb('images'),
    isActive: boolean('is_active').default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    searchVector: tsvectorType('search_vector'),
}, (t) => ({
    categoryIdIdx: index('products_category_id_idx').on(t.categoryId),
    searchVectorIdx: index('search_vector_idx').using('gin', t.searchVector),
    nameTrgmIdx: index('name_trgm_idx').using('gin', t.name), // Uses gin_trgm_ops in SQL migration
    // Active-catalog partial composite indexes (idx_products_active_newest, idx_products_active_cat_newest,
    // idx_products_active_price_id) are maintained via SQL migrations 0017 & 0019.
    attributesNormalizedIdx: index('idx_products_attributes_normalized').using('gin', t.attributesNormalized), // Uses jsonb_path_ops in SQL migration 0016
}));

export const cartItems = pgTable('cart_items', {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'cascade' }).notNull(),
    productId: uuid('product_id').references(() => products.id, { onDelete: 'cascade' }).notNull(),
    quantity: integer('quantity').notNull().default(1), // Must be > 0
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
    unq: unique('cart_items_customer_id_product_id_unique').on(t.customerId, t.productId),
    productIdIdx: index('idx_cart_items_product_id').on(t.productId),
}));

export const orders = pgTable('orders', {
    id: uuid('id').primaryKey().defaultRandom(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    stripePaymentIntentId: varchar('stripe_payment_intent_id', { length: 255 }).unique(),
    stripeChargeId: varchar('stripe_charge_id', { length: 255 }),
    status: orderStatusEnum('status').default('pending').notNull(),
    paymentStatus: varchar('payment_status', { length: 32 }).default('unpaid').notNull(),
    currency: varchar('currency', { length: 10 }).default('usd').notNull(),
    totalAmount: bigint('total_amount', { mode: 'number' }).notNull(), // Must be >= 0
    refundedAmount: bigint('refunded_amount', { mode: 'number' }).default(0).notNull(),
    shippingAddress: jsonb('shipping_address').notNull(),
    paidAt: timestamp('paid_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
    customerCreatedAtIdx: index('idx_orders_customer_created_at').on(t.customerId, t.createdAt),
    createdAtDescIdx: index('idx_orders_created_at_desc').on(t.createdAt),
    paymentStatusIdx: index('idx_orders_payment_status').on(t.paymentStatus),
}));

export const orderItems = pgTable('order_items', {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'cascade' }).notNull(),
    productId: uuid('product_id').references(() => products.id),
    productNameAtPurchase: varchar('product_name_at_purchase', { length: 255 }).notNull(),
    quantity: integer('quantity').notNull(), // Must be > 0
    priceAtPurchase: bigint('price_at_purchase', { mode: 'number' }).notNull(), // Must be >= 0
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
    orderIdIdx: index('idx_order_items_order_id').on(t.orderId),
    productIdIdx: index('idx_order_items_product_id').on(t.productId),
}));

export const stripeEvents = pgTable('stripe_events', {
    id: varchar('id', { length: 255 }).primaryKey(),
    type: varchar('type', { length: 255 }),
    status: varchar('status', { length: 255 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
}, (t) => ({
    createdAtIdx: index('idx_stripe_events_created_at').on(t.createdAt),
}));

export const inventoryReservations = pgTable('inventory_reservations', {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id').references(() => orders.id, { onDelete: 'cascade' }).notNull(),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    productId: uuid('product_id').references(() => products.id).notNull(),
    quantity: integer('quantity').notNull(), // Must be > 0
    status: reservationStatusEnum('status').default('reserved').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
    orderIdIdx: index('idx_inventory_reservations_order_id').on(t.orderId),
    customerIdIdx: index('idx_inventory_reservations_customer_id').on(t.customerId),
    productIdIdx: index('idx_inventory_reservations_product_id').on(t.productId),
}));

export const staffAuditLogs = pgTable('staff_audit_logs', {
    id: uuid('id').primaryKey().defaultRandom(),
    actorStaffId: uuid('actor_staff_id').references(() => staffUsers.id, { onDelete: 'set null' }),
    actorEmail: varchar('actor_email', { length: 255 }),
    action: varchar('action', { length: 100 }).notNull(),
    targetType: varchar('target_type', { length: 50 }),
    targetId: varchar('target_id', { length: 255 }),
    ipAddress: varchar('ip_address', { length: 64 }),
    userAgent: text('user_agent'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (t) => ({
    createdAtIdx: index('idx_staff_audit_logs_created_at').on(t.createdAt),
    actorCreatedAtIdx: index('idx_staff_audit_logs_actor_created_at').on(t.actorStaffId, t.createdAt),
    actionCreatedAtIdx: index('idx_staff_audit_logs_action_created_at').on(t.action, t.createdAt),
}));

// Relations for relational queries
export const staffUsersRelations = relations(staffUsers, ({ many }) => ({
    auditLogs: many(staffAuditLogs),
}));

export const staffAuditLogsRelations = relations(staffAuditLogs, ({ one }) => ({
    actor: one(staffUsers, {
        fields: [staffAuditLogs.actorStaffId],
        references: [staffUsers.id],
    }),
}));

export const customersRelations = relations(customers, ({ one, many }) => ({
    profile: one(customerProfiles, {
        fields: [customers.id],
        references: [customerProfiles.customerId]
    }),
    cartItems: many(cartItems),
    orders: many(orders),
    inventoryReservations: many(inventoryReservations),
}));

export const customerProfilesRelations = relations(customerProfiles, ({ one }) => ({
    customer: one(customers, {
        fields: [customerProfiles.customerId],
        references: [customers.id]
    }),
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
    parent: one(categories, {
        fields: [categories.parentId],
        references: [categories.id],
    }),
    children: many(categories),
    products: many(products),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
    category: one(categories, {
        fields: [products.categoryId],
        references: [categories.id]
    }),
    cartItems: many(cartItems),
    orderItems: many(orderItems),
    inventoryReservations: many(inventoryReservations),
}));

export const cartItemsRelations = relations(cartItems, ({ one }) => ({
    customer: one(customers, {
        fields: [cartItems.customerId],
        references: [customers.id]
    }),
    product: one(products, {
        fields: [cartItems.productId],
        references: [products.id]
    }),
}));

export const ordersRelations = relations(orders, ({ one, many }) => ({
    customer: one(customers, {
        fields: [orders.customerId],
        references: [customers.id]
    }),
    items: many(orderItems),
    reservations: many(inventoryReservations),
}));

export const orderItemsRelations = relations(orderItems, ({ one }) => ({
    order: one(orders, {
        fields: [orderItems.orderId],
        references: [orders.id]
    }),
    product: one(products, {
        fields: [orderItems.productId],
        references: [products.id]
    }),
}));

export const inventoryReservationsRelations = relations(inventoryReservations, ({ one }) => ({
    order: one(orders, {
        fields: [inventoryReservations.orderId],
        references: [orders.id]
    }),
    customer: one(customers, {
        fields: [inventoryReservations.customerId],
        references: [customers.id]
    }),
    product: one(products, {
        fields: [inventoryReservations.productId],
        references: [products.id]
    }),
}));

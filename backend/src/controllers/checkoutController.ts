import { Request, Response } from 'express';
import Stripe from 'stripe';
import { db } from '../db';
import { cartItems, orders, customers } from '../db/schema';
import { eq, sql } from 'drizzle-orm';
import {
    withCustomerTransaction,
    withGuestCheckoutTransaction,
    aggregateStockByProduct,
    restoreProductStockBatch,
} from '../db/utils';
import { redisClient, acquireRedisLock, releaseRedisLock } from '../lib/redis';
import { migrateGuestCartToCustomer } from '../lib/cart';
import {
    getStripeClient,
    getStripeWebhookSecret,
    cancelPaymentIntentSafely,
    getStoreCurrency,
    getStripeMinimumChargeMinorUnits,
    formatCurrencyMinorUnits,
    sanitizeErrorForLog,
} from '../lib/stripe';
import { timingSafeEqualStrings } from '../lib/crypto';
import { sendEmail } from '../lib/email';
import crypto from 'crypto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUEST_SESSION_REGEX = /^[0-9a-f]{64}$/i;
const PAYMENT_INTENT_ID_REGEX = /^pi_[A-Za-z0-9_]+$/;
const CUSTOMER_RESERVATION_TTL_MINUTES = 15;
const GUEST_RESERVATION_TTL_MINUTES = 10;
const MAX_ACTIVE_GUEST_CHECKOUTS_PER_IP = 3;
const CHECKOUT_LOCK_TTL_SECONDS = 25;

interface ProcessedCheckoutItem {
    product: {
        id: string;
        name: string;
        price: number;
        stock_quantity: number;
    };
    quantity: number;
}

interface CreatedCheckoutRecord {
    id: string;
    totalAmount: number;
    expiresAt: string;
}

interface OrderEmailItem {
    productName: string;
    quantity: number;
    unitPriceCents: number;
}

class CheckoutDomainError extends Error {
    constructor(
        public readonly statusCode: number,
        message: string,
        public readonly code?: string
    ) {
        super(message);
        this.name = 'CheckoutDomainError';
    }
}

/**
 * Maps internal PostgreSQL, Stripe, and domain errors to clean, safe HTTP responses
 * without leaking raw database constraints, stack details, or Stripe API internals (M3).
 */
function classifyCheckoutError(error: any): { statusCode: number; message: string } {
    if (error instanceof CheckoutDomainError) {
        return { statusCode: error.statusCode, message: error.message };
    }

    const pgCode = error?.code || error?.cause?.code;
    const pgMessage = String(error?.cause?.message || error?.message || '');

    // Intentional RAISE EXCEPTION errors emitted by public.reserve_product_stock() / reserve_products_stock_batch()
    if (pgCode === 'P0001') {
        if (/out of stock|no longer available/i.test(pgMessage)) {
            return { statusCode: 409, message: pgMessage };
        }
        if (/exceeds the maximum quantity|Invalid reservation quantity/i.test(pgMessage)) {
            return { statusCode: 400, message: pgMessage };
        }
    }

    if (error instanceof Stripe.errors.StripeError) {
        if (error.type === 'StripeCardError') {
            return { statusCode: 400, message: error.message || 'Payment method was declined.' };
        }
        return {
            statusCode: 503,
            message: 'Payment processor is temporarily unavailable. Please try again shortly.',
        };
    }

    return {
        statusCode: 500,
        message: 'Unable to initialize checkout right now. Please try again shortly.',
    };
}

/**
 * Ensures an authenticated customer has a linked Stripe Customer ID (`customers.stripe_customer_id`)
 * to improve Stripe Radar trust scoring, receipts, and future saved-card support (M2, L2).
 * Set `forceRecreate = true` to recover automatically if a persisted Stripe Customer was deleted.
 */
async function ensureStripeCustomer(
    customerId: string,
    email: string,
    fullName: string,
    phone?: string,
    forceRecreate = false
): Promise<string | undefined> {
    try {
        const [customerRow] = await db
            .select({ stripeCustomerId: customers.stripeCustomerId, email: customers.email })
            .from(customers)
            .where(eq(customers.id, customerId))
            .limit(1);

        if (!forceRecreate && customerRow?.stripeCustomerId) {
            return customerRow.stripeCustomerId;
        }

        const stripe = getStripeClient();
        const idempotencyKey = forceRecreate
            ? `stripe_customer_${customerId}_recreate_${crypto.randomBytes(6).toString('hex')}`
            : `stripe_customer_${customerId}`;
        const created = await stripe.customers.create(
            {
                email: customerRow?.email || email,
                ...(fullName ? { name: fullName } : {}),
                ...(phone ? { phone } : {}),
                metadata: { customerId },
            },
            { idempotencyKey }
        );

        await db
            .update(customers)
            .set({ stripeCustomerId: created.id, updatedAt: new Date() })
            .where(eq(customers.id, customerId));

        return created.id;
    } catch (err: any) {
        // Non-fatal: PaymentIntent can still succeed even if Stripe Customer provisioning hits a transient snag
        console.warn('[Checkout] Stripe Customer provisioning skipped:', {
            customerId,
            forceRecreate,
            error: sanitizeErrorForLog(err),
        });
        return undefined;
    }
}

function isMissingStripeCustomerError(err: any): boolean {
    if (!err || typeof err !== 'object') return false;
    const code = String(err.code || '').toLowerCase();
    const param = String(err.param || '').toLowerCase();
    const message = String(err.message || '');
    return code === 'resource_missing' && (param === 'customer' || /no such customer/i.test(message));
}

const escapeHtml = (value: unknown): string => {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

/**
 * Atomically releases all still-active (`reserved`) inventory reservations for an order,
 * restores product stock only for rows actually released, and transitions a `pending`
 * order to `cancelled`. Used for compensating rollbacks when Stripe PaymentIntent
 * creation or DB linking fails.
 */
async function releaseOrderReservationsAndCancel(
    orderId: string,
    paymentStatus: 'canceled' | 'failed' = 'canceled'
): Promise<void> {
    await db.transaction(async (tx) => {
        const releasedRows = await tx.execute(sql`
            UPDATE inventory_reservations
            SET status = 'released'
            WHERE order_id = ${orderId}::uuid
              AND status = 'reserved'
            RETURNING product_id, quantity
        `);

        // Aggregate per product and restore all stock in ONE deadlock-safe set-based round-trip (R2 L1)
        const restoreByProduct = aggregateStockByProduct(
            releasedRows.rows as Array<{ product_id: string; quantity: number }>
        );
        await restoreProductStockBatch(tx, restoreByProduct);

        await tx.execute(sql`
            UPDATE orders
            SET status = 'cancelled',
                payment_status = ${paymentStatus},
                cancelled_at = COALESCE(cancelled_at, NOW()),
                updated_at = NOW()
            WHERE id = ${orderId}::uuid
              AND status = 'pending'
        `);
    });
}

async function sendOrderConfirmationEmail(
    toEmail: string,
    orderId: string,
    totalAmountMinorUnits: number,
    currency: string,
    items: OrderEmailItem[],
    shippingAddress: Record<string, any>
): Promise<void> {
    const shortId = (orderId.split('-')[0] || orderId).toUpperCase();
    const currencyUpper = currency.trim().toUpperCase() || 'USD';
    const itemRows = items
        .map(
            (item) =>
                `<tr>
                    <td style="padding:8px 0;border-bottom:1px solid #eee;">${escapeHtml(item.productName)} &times; ${item.quantity}</td>
                    <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;">${escapeHtml(formatCurrencyMinorUnits(item.unitPriceCents * item.quantity, currency))}</td>
                </tr>`
        )
        .join('');

    const addrLine = [
        shippingAddress?.firstName && shippingAddress?.lastName
            ? `${shippingAddress.firstName} ${shippingAddress.lastName}`
            : null,
        shippingAddress?.addressLine1,
        shippingAddress?.addressLine2,
        [shippingAddress?.city, shippingAddress?.state, shippingAddress?.postalCode].filter(Boolean).join(', '),
        shippingAddress?.country,
    ]
        .filter(Boolean)
        .map(escapeHtml)
        .join('<br/>');

    const html = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#111;">
            <h2>Thank you for your order!</h2>
            <p>Your payment has been confirmed and your order <strong>#${escapeHtml(shortId)}</strong> is now processing.</p>
            <table style="width:100%;border-collapse:collapse;margin:16px 0;">
                <tbody>
                    ${itemRows}
                    <tr>
                        <td style="padding:12px 0;font-weight:bold;">Total Paid</td>
                        <td style="padding:12px 0;font-weight:bold;text-align:right;">${escapeHtml(formatCurrencyMinorUnits(totalAmountMinorUnits, currency))} ${escapeHtml(currencyUpper)}</td>
                    </tr>
                </tbody>
            </table>
            ${addrLine ? `<p><strong>Shipping To:</strong><br/>${addrLine}</p>` : ''}
            <p style="color:#666;font-size:12px;">Order reference: ${escapeHtml(orderId)}</p>
        </div>
    `;

    await sendEmail({
        to: toEmail,
        subject: `Order Confirmed (#${shortId}) - Acme Store`,
        html,
    });
}

async function sendOversellAutoRefundEmail(
    toEmail: string,
    orderId: string,
    refundedMinorUnits: number,
    currency: string
): Promise<void> {
    const shortId = (orderId.split('-')[0] || orderId).toUpperCase();
    const currencyUpper = currency.trim().toUpperCase() || 'USD';
    const html = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#111;">
            <h2>Automatic Refund Issued for Order #${escapeHtml(shortId)}</h2>
            <p>Your checkout reservation expired before payment completed and one or more items sold out in the meantime.</p>
            <p>We have automatically issued a full refund of <strong>${escapeHtml(formatCurrencyMinorUnits(refundedMinorUnits, currency))} ${escapeHtml(currencyUpper)}</strong> to your original payment method. Please allow 5–10 business days for the refund to appear on your statement.</p>
            <p style="color:#666;font-size:12px;">Order reference: ${escapeHtml(orderId)}</p>
        </div>
    `;

    await sendEmail({
        to: toEmail,
        subject: `Automatic Refund Issued (#${shortId}) - Acme Store`,
        html,
    });
}

async function sendPaymentMismatchAutoRefundEmail(
    toEmail: string,
    orderId: string,
    refundedMinorUnits: number,
    currency: string
): Promise<void> {
    const shortId = (orderId.split('-')[0] || orderId).toUpperCase();
    const currencyUpper = currency.trim().toUpperCase() || 'USD';
    const html = `
        <div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#111;">
            <h2>Automatic Refund Issued for Order #${escapeHtml(shortId)}</h2>
            <p>We detected a discrepancy between the payment amount or currency received and your order total, so your order was automatically cancelled.</p>
            <p>We have automatically issued a full refund of <strong>${escapeHtml(formatCurrencyMinorUnits(refundedMinorUnits, currency))} ${escapeHtml(currencyUpper)}</strong> to your original payment method. Please allow 5–10 business days for the refund to appear on your statement.</p>
            <p style="color:#666;font-size:12px;">Order reference: ${escapeHtml(orderId)}</p>
        </div>
    `;

    await sendEmail({
        to: toEmail,
        subject: `Automatic Refund Issued (#${shortId}) - Acme Store`,
        html,
    });
}

/**
 * Releases any prior unpaid abandoned pending order(s) for the same shopper before
 * starting a new checkout session so a shopper cannot stack multiple stock holds
 * (and refreshing checkout never locks the shopper out of their own reserved units) (H2).
 */
async function releasePriorShopperPendingOrders(
    customerId: string | undefined,
    guestSessionId: string | undefined
): Promise<void> {
    if (customerId) {
        const priorPending = await db.execute(sql`
            SELECT id, stripe_payment_intent_id
            FROM orders
            WHERE customer_id = ${customerId}::uuid
              AND status = 'pending'
              AND payment_status IN ('unpaid', 'failed')
        `);
        for (const row of priorPending.rows as Array<{ id: string; stripe_payment_intent_id?: string | null }>) {
            if (row.stripe_payment_intent_id) {
                const outcome = await cancelPaymentIntentSafely(row.stripe_payment_intent_id, 'abandoned');
                if (outcome === 'already_succeeded') {
                    // Payment just settled — abort new checkout so customer is never double-charged while webhook finalizes (H2)
                    throw new CheckoutDomainError(
                        409,
                        'Payment for your previous checkout has already completed. Please refresh your order history before placing another order.',
                        'PRIOR_PAYMENT_SUCCEEDED'
                    );
                }
                if (outcome === 'already_processing') {
                    // Async bank payment (e.g. ACH/SEPA) is actively settling — never release reserved stock (H2)
                    throw new CheckoutDomainError(
                        409,
                        'Your previous checkout payment is currently processing and cannot be replaced until it settles or fails.',
                        'PRIOR_PAYMENT_PROCESSING'
                    );
                }
                if (outcome === 'failed') {
                    // Fail closed: never cancel locally or release stock while the Stripe PaymentIntent remains live (H2)
                    throw new CheckoutDomainError(
                        503,
                        'Unable to release your previous checkout session with our payment processor right now. Please try again shortly.',
                        'PRIOR_PI_CANCEL_FAILED'
                    );
                }
            }
            await releaseOrderReservationsAndCancel(String(row.id), 'canceled');
        }
        return;
    }

    if (guestSessionId) {
        const priorOrderId = await redisClient.get(`guest_active_order:${guestSessionId}`);
        if (priorOrderId && UUID_REGEX.test(priorOrderId)) {
            const priorRes = await db.execute(sql`
                SELECT id, stripe_payment_intent_id
                FROM orders
                WHERE id = ${priorOrderId}::uuid
                  AND customer_id IS NULL
                  AND status = 'pending'
                  AND payment_status IN ('unpaid', 'failed')
                LIMIT 1
            `);
            const row = priorRes.rows[0] as { id: string; stripe_payment_intent_id?: string | null } | undefined;
            if (row) {
                if (row.stripe_payment_intent_id) {
                    const outcome = await cancelPaymentIntentSafely(row.stripe_payment_intent_id, 'abandoned');
                    if (outcome === 'already_succeeded') {
                        await redisClient.del(`guest_active_order:${guestSessionId}`).catch(() => {});
                        throw new CheckoutDomainError(
                            409,
                            'Payment for your previous checkout has already completed. Please refresh to view your order confirmation.',
                            'PRIOR_PAYMENT_SUCCEEDED'
                        );
                    }
                    if (outcome === 'already_processing') {
                        throw new CheckoutDomainError(
                            409,
                            'Payment for your previous checkout is currently processing and cannot be replaced until it settles or fails.',
                            'PRIOR_PAYMENT_PROCESSING'
                        );
                    }
                    if (outcome === 'failed') {
                        // Fail closed: preserve guest_active_order & local reservation while Stripe PI stays live (H2)
                        throw new CheckoutDomainError(
                            503,
                            'Unable to release your previous checkout session with our payment processor right now. Please try again shortly.',
                            'PRIOR_PI_CANCEL_FAILED'
                        );
                    }
                }
                await releaseOrderReservationsAndCancel(String(row.id), 'canceled');
            }
            await redisClient.del(`guest_active_order:${guestSessionId}`).catch(() => {});
        }
    }
}

/**
 * Enforces a live-DB-verified cap on simultaneous unpaid guest checkouts originating
 * from a single IP across distinct guest sessions (prevents rotating-session Denial-of-Inventory) (H2).
 */
async function enforceGuestIpActiveCheckoutCap(ip: string): Promise<boolean> {
    const key = `guest_ip_pending_orders:${ip}`;
    const trackedIds = await redisClient.smembers(key);
    if (trackedIds.length === 0) return true;

    const validIds = trackedIds.filter((id) => UUID_REGEX.test(id));
    if (validIds.length === 0) {
        await redisClient.del(key).catch(() => {});
        return true;
    }

    const activeRes = await db.execute(sql`
        SELECT id
        FROM orders
        WHERE id = ANY(ARRAY[${sql.join(validIds.map((id) => sql`${id}::uuid`), sql`, `)}])
          AND status = 'pending'
          AND payment_status IN ('unpaid', 'failed')
    `);
    const stillActive = new Set(activeRes.rows.map((r: any) => String(r.id)));
    const staleIds = trackedIds.filter((id) => !stillActive.has(id));
    if (staleIds.length > 0) {
        await redisClient.srem(key, ...staleIds).catch(() => {});
    }

    return stillActive.size < MAX_ACTIVE_GUEST_CHECKOUTS_PER_IP;
}

export const createCheckoutSession = async (req: Request, res: Response) => {
    let checkoutLockKey: string | null = null;
    let checkoutLockToken: string | null = null;
    try {
        const { guestSessionId, shippingAddress } = req.body;
        let cartToProcess: Array<{ productId: string; quantity: number }> = [];
        const customerId = req.customer?.id;
        const validGuestSessionId =
            typeof guestSessionId === 'string' && GUEST_SESSION_REGEX.test(guestSessionId)
                ? guestSessionId
                : undefined;
        const clientIp = req.ip || 'unknown';

        if (!customerId && !validGuestSessionId) {
            return res.status(400).json({ error: 'Cart is empty' });
        }

        // Acquire per-shopper distributed mutex to prevent double-submit duplicate orders & guest_active_order races (H2)
        const shopperLockId = customerId ? `customer:${customerId}` : `guest:${validGuestSessionId}`;
        const lockKey = `checkout_lock:${shopperLockId}`;
        const lockResult = await acquireRedisLock(lockKey, CHECKOUT_LOCK_TTL_SECONDS);
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return res.status(409).json({
                    error: 'A checkout request is already in progress. Please wait a moment and try again.',
                });
            }
            console.error('[Checkout] Redis checkout lock unavailable:', {
                lockKey,
                error: sanitizeErrorForLog(lockResult.error),
            });
            return res.status(503).json({
                error: 'Checkout service is temporarily unavailable. Please try again shortly.',
            });
        }
        checkoutLockKey = lockKey;
        checkoutLockToken = lockResult.token;

        // 1. Resolve Cart
        if (customerId) {
            if (validGuestSessionId) {
                await migrateGuestCartToCustomer(customerId, validGuestSessionId);
            }
            const items = await withCustomerTransaction(customerId, async (tx) => {
                return await tx.select().from(cartItems).where(eq(cartItems.customerId, customerId));
            });
            cartToProcess = items.map((i: any) => ({ productId: i.productId, quantity: Number(i.quantity) }));
        } else if (validGuestSessionId) {
            const rawItems = await redisClient.hgetall(`guest_cart:${validGuestSessionId}`);
            for (const [productId, dataStr] of Object.entries(rawItems)) {
                if (!UUID_REGEX.test(productId)) continue;
                try {
                    const parsed = JSON.parse(dataStr);
                    const qty = Number(parsed?.quantity);
                    if (Number.isInteger(qty) && qty > 0) {
                        cartToProcess.push({ productId, quantity: qty });
                    }
                } catch {
                    console.warn('[Checkout] Skipping malformed guest cart entry:', { productId });
                }
            }
        }

        if (cartToProcess.length === 0) {
            return res.status(400).json({ error: 'Cart is empty' });
        }

        // Release any prior unpaid pending checkout for this shopper before creating a new hold (H2)
        await releasePriorShopperPendingOrders(customerId, validGuestSessionId);

        // Enforce per-IP cap on concurrent unpaid guest checkouts across rotating sessions (H2)
        if (!customerId) {
            const underCap = await enforceGuestIpActiveCheckoutCap(clientIp);
            if (!underCap) {
                return res.status(429).json({
                    error: 'Too many active unpaid checkouts from this network. Please complete an existing checkout or wait a few minutes.',
                });
            }
        }

        // Deterministic product locking order prevents PostgreSQL deadlocks (40P01)
        cartToProcess.sort((a, b) => a.productId.localeCompare(b.productId));

        // 2. Lock Inventory, Validate Total, Create Pending Order + Order-Linked Reservations
        // Both customer AND guest checkouts execute under non-bypass `storefront_rls` (M7).
        const reservationTtlMinutes = customerId ? CUSTOMER_RESERVATION_TTL_MINUTES : GUEST_RESERVATION_TTL_MINUTES;
        const preGeneratedOrderId = crypto.randomUUID();
        const runInTransaction = <T>(cb: (tx: any) => Promise<T>): Promise<T> =>
            customerId
                ? withCustomerTransaction(customerId, cb)
                : withGuestCheckoutTransaction(preGeneratedOrderId, cb);

        const checkoutData: CreatedCheckoutRecord = await runInTransaction(async (tx: any) => {
            let totalAmount = 0;
            const processedItems: ProcessedCheckoutItem[] = [];

            const productIdsSql = sql.join(
                cartToProcess.map((item) => sql`${item.productId}::uuid`),
                sql`, `
            );
            const quantitiesSql = sql.join(
                cartToProcess.map((item) => sql`${item.quantity}::integer`),
                sql`, `
            );

            // Atomically lock ALL cart products in deterministic UUID order, verify stock & max_per_order,
            // and decrement in ONE set-based DB round-trip (L3).
            const productRes = await tx.execute(sql`
                SELECT id, name, price, stock_quantity, reserved_quantity
                FROM public.reserve_products_stock_batch(
                    ARRAY[${productIdsSql}]::uuid[],
                    ARRAY[${quantitiesSql}]::integer[]
                )
            `);

            const reservedRows = productRes.rows as Array<{
                id: string;
                name: string;
                price: string | number;
                stock_quantity: number;
                reserved_quantity: number;
            }>;

            if (reservedRows.length === 0) {
                throw new CheckoutDomainError(409, 'One or more items in your cart are out of stock', 'OUT_OF_STOCK');
            }

            for (const product of reservedRows) {
                const unitPrice = Number(product.price);
                const reservedQty = Number(product.reserved_quantity);
                totalAmount += unitPrice * reservedQty;
                processedItems.push({
                    product: {
                        id: String(product.id),
                        name: String(product.name),
                        price: unitPrice,
                        stock_quantity: Number(product.stock_quantity),
                    },
                    quantity: reservedQty,
                });
            }

            const storeCurrency = getStoreCurrency();
            const minChargeMinorUnits = getStripeMinimumChargeMinorUnits(storeCurrency);

            if (totalAmount < minChargeMinorUnits) {
                throw new CheckoutDomainError(
                    400,
                    `Order total must be at least ${formatCurrencyMinorUnits(minChargeMinorUnits, storeCurrency)} ${storeCurrency.toUpperCase()}`,
                    'MINIMUM_AMOUNT'
                );
            }

            // Create Pending Order FIRST with deterministic UUID so guest RLS & reservations bind strictly to order_id (C2, M7)
            const orderRes = await tx.execute(sql`
                INSERT INTO orders (id, customer_id, total_amount, currency, payment_status, shipping_address, status)
                VALUES (
                    ${preGeneratedOrderId}::uuid,
                    ${customerId || null},
                    ${totalAmount},
                    ${storeCurrency},
                    'unpaid',
                    ${JSON.stringify(shippingAddress)}::jsonb,
                    'pending'
                )
                RETURNING id
            `);
            const orderId = String(orderRes.rows[0].id);

            let reservationExpiresAt = new Date(Date.now() + reservationTtlMinutes * 60 * 1000).toISOString();

            const orderItemValues = sql.join(
                processedItems.map(
                    (pItem) =>
                        sql`(${orderId}::uuid, ${pItem.product.id}::uuid, ${pItem.product.name}, ${pItem.quantity}, ${pItem.product.price})`
                ),
                sql`, `
            );
            await tx.execute(sql`
                INSERT INTO order_items (order_id, product_id, product_name_at_purchase, quantity, price_at_purchase)
                VALUES ${orderItemValues}
            `);

            const reservationValues = sql.join(
                processedItems.map(
                    (pItem) =>
                        sql`(${orderId}::uuid, ${customerId || null}, ${pItem.product.id}::uuid, ${pItem.quantity}, 'reserved', NOW() + (${reservationTtlMinutes} * INTERVAL '1 minute'))`
                ),
                sql`, `
            );
            const resRow = await tx.execute(sql`
                INSERT INTO inventory_reservations (order_id, customer_id, product_id, quantity, status, expires_at)
                VALUES ${reservationValues}
                RETURNING expires_at
            `);
            if (resRow.rows[0]?.expires_at) {
                reservationExpiresAt = new Date(resRow.rows[0].expires_at).toISOString();
            }

            // Save address to customer's address book if requested
            if (customerId && shippingAddress.saveInfo) {
                const profileRes = await tx.execute(sql`
                    SELECT shipping_address 
                    FROM customer_profiles 
                    WHERE customer_id = ${customerId} 
                    LIMIT 1
                `);

                const currentAddresses: any[] = Array.isArray(profileRes.rows[0]?.shipping_address)
                    ? profileRes.rows[0].shipping_address
                    : [];

                const normalizedLine2 = (shippingAddress.addressLine2 || '').trim().toLowerCase();
                const normalizedCountry = (shippingAddress.country || 'US').trim().toUpperCase();

                const isDuplicate = currentAddresses.some((addr: any) =>
                    (addr.addressLine1 || '').trim().toLowerCase() === (shippingAddress.addressLine1 || '').trim().toLowerCase() &&
                    (addr.addressLine2 || '').trim().toLowerCase() === normalizedLine2 &&
                    (addr.city || '').trim().toLowerCase() === (shippingAddress.city || '').trim().toLowerCase() &&
                    (addr.state || '').trim().toLowerCase() === (shippingAddress.state || '').trim().toLowerCase() &&
                    (addr.postalCode || '').trim().toLowerCase() === (shippingAddress.postalCode || '').trim().toLowerCase() &&
                    (addr.country || 'US').trim().toUpperCase() === normalizedCountry &&
                    (addr.firstName || '').trim().toLowerCase() === (shippingAddress.firstName || '').trim().toLowerCase() &&
                    (addr.lastName || '').trim().toLowerCase() === (shippingAddress.lastName || '').trim().toLowerCase()
                );

                if (!isDuplicate) {
                    const isFirst = currentAddresses.length === 0;

                    let label = shippingAddress.label?.trim() || '';
                    if (!label) {
                        const existingLabels = new Set(
                            currentAddresses
                                .map((a: any) => a.label?.toLowerCase()?.trim())
                                .filter(Boolean)
                        );
                        let index = 1;
                        while (existingLabels.has(`address ${index}`)) {
                            index++;
                        }
                        label = `Address ${index}`;
                    }

                    const newAddressEntry = {
                        id: crypto.randomUUID(),
                        label,
                        firstName: shippingAddress.firstName,
                        lastName: shippingAddress.lastName,
                        mobile: shippingAddress.mobile,
                        addressLine1: shippingAddress.addressLine1,
                        ...(shippingAddress.addressLine2 ? { addressLine2: shippingAddress.addressLine2 } : {}),
                        city: shippingAddress.city,
                        state: shippingAddress.state,
                        postalCode: shippingAddress.postalCode,
                        country: shippingAddress.country || 'US',
                        isDefault: isFirst,
                    };

                    const updatedAddresses = [...currentAddresses, newAddressEntry];

                    if (profileRes.rows.length === 0) {
                        await tx.execute(sql`
                            INSERT INTO customer_profiles (customer_id, shipping_address, updated_at)
                            VALUES (${customerId}, ${JSON.stringify(updatedAddresses)}::jsonb, NOW())
                        `);
                    } else {
                        await tx.execute(sql`
                            UPDATE customer_profiles
                            SET shipping_address = ${JSON.stringify(updatedAddresses)}::jsonb,
                                updated_at = NOW()
                            WHERE customer_id = ${customerId}
                        `);
                    }
                }
            }

            return { id: orderId, totalAmount, expiresAt: reservationExpiresAt };
        });

        // 3. Create Stripe Payment Intent with Radar Shipping, Stripe Customer, Idempotency Key & Compensating Rollback (C3, M2)
        const storeCurrency = getStoreCurrency();
        let paymentIntent: Stripe.PaymentIntent | null = null;
        try {
            const stripe = getStripeClient();
            const recipientName = `${shippingAddress.firstName} ${shippingAddress.lastName}`.trim();
            const stripeCustomerId = customerId
                ? await ensureStripeCustomer(customerId, shippingAddress.email, recipientName, shippingAddress.mobile)
                : undefined;

            const buildPaymentIntentParams = (
                resolvedStripeCustomerId?: string
            ): Stripe.PaymentIntentCreateParams => ({
                amount: checkoutData.totalAmount,
                currency: storeCurrency,
                automatic_payment_methods: { enabled: true },
                ...(resolvedStripeCustomerId ? { customer: resolvedStripeCustomerId } : {}),
                receipt_email: shippingAddress.email,
                description: `Acme Store Order #${(checkoutData.id.split('-')[0] || checkoutData.id).toUpperCase()}`,
                shipping: {
                    name: recipientName,
                    phone: shippingAddress.mobile,
                    address: {
                        line1: shippingAddress.addressLine1,
                        ...(shippingAddress.addressLine2 ? { line2: shippingAddress.addressLine2 } : {}),
                        city: shippingAddress.city,
                        state: shippingAddress.state,
                        postal_code: shippingAddress.postalCode,
                        country: shippingAddress.country || 'US',
                    },
                },
                metadata: {
                    orderId: checkoutData.id,
                    customerId: customerId || 'guest',
                    ...(!customerId && validGuestSessionId ? { guestSessionId: validGuestSessionId } : {}),
                },
            });

            try {
                paymentIntent = await stripe.paymentIntents.create(buildPaymentIntentParams(stripeCustomerId), {
                    idempotencyKey: `checkout_pi_${checkoutData.id}`,
                });
            } catch (piErr: any) {
                // Recover automatically if a stored stripe_customer_id was deleted or rotated in Stripe (L2)
                if (customerId && stripeCustomerId && isMissingStripeCustomerError(piErr)) {
                    console.warn('[Checkout] Stale Stripe Customer ID detected; clearing and re-provisioning:', {
                        customerId,
                        staleStripeCustomerId: stripeCustomerId,
                    });
                    await db
                        .update(customers)
                        .set({ stripeCustomerId: null, updatedAt: new Date() })
                        .where(eq(customers.id, customerId))
                        .catch(() => {});

                    const refreshedStripeCustomerId = await ensureStripeCustomer(
                        customerId,
                        shippingAddress.email,
                        recipientName,
                        shippingAddress.mobile,
                        true
                    );
                    paymentIntent = await stripe.paymentIntents.create(
                        buildPaymentIntentParams(refreshedStripeCustomerId),
                        { idempotencyKey: `checkout_pi_${checkoutData.id}_retry` }
                    );
                } else {
                    throw piErr;
                }
            }

            // Link PaymentIntent ID to order
            await db.execute(sql`
                UPDATE orders
                SET stripe_payment_intent_id = ${paymentIntent.id},
                    updated_at = NOW()
                WHERE id = ${checkoutData.id}::uuid
            `);

            // Track active unpaid guest order for auto-release on retry & per-IP DoI cap (H2)
            if (!customerId && validGuestSessionId) {
                const trackPipe = redisClient.pipeline();
                trackPipe.set(
                    `guest_active_order:${validGuestSessionId}`,
                    checkoutData.id,
                    'EX',
                    (GUEST_RESERVATION_TTL_MINUTES + 5) * 60
                );
                trackPipe.sadd(`guest_ip_pending_orders:${clientIp}`, checkoutData.id);
                trackPipe.expire(`guest_ip_pending_orders:${clientIp}`, (GUEST_RESERVATION_TTL_MINUTES + 5) * 60);
                await trackPipe.exec().catch(() => {});
            }
        } catch (stripeOrLinkErr) {
            // Compensating rollback: cancel created PaymentIntent (if any) & release reserved stock immediately
            let canSafelyReleaseLocalOrder = true;
            if (paymentIntent?.id) {
                const cancelOutcome = await cancelPaymentIntentSafely(paymentIntent.id, 'abandoned');
                if (cancelOutcome === 'already_succeeded' || cancelOutcome === 'already_processing') {
                    canSafelyReleaseLocalOrder = false;
                    console.error('[Checkout] Skipping compensating rollback because PaymentIntent is already processing/succeeded:', {
                        orderId: checkoutData.id,
                        paymentIntentId: paymentIntent.id,
                        cancelOutcome,
                    });
                } else if (cancelOutcome === 'failed') {
                    // clientSecret never left the server so the PI cannot be confirmed by the shopper,
                    // but log a critical alert so operators can inspect why Stripe cancel failed.
                    console.error('[Checkout] CRITICAL: Failed to cancel unexposed PaymentIntent during compensating rollback:', {
                        orderId: checkoutData.id,
                        paymentIntentId: paymentIntent.id,
                    });
                }
            }
            if (canSafelyReleaseLocalOrder) {
                try {
                    await releaseOrderReservationsAndCancel(checkoutData.id, 'failed');
                } catch (rollbackErr) {
                    console.error('[Checkout] CRITICAL compensating inventory rollback failed:', {
                        orderId: checkoutData.id,
                        error: sanitizeErrorForLog(rollbackErr),
                    });
                }
            }
            throw stripeOrLinkErr;
        }

        return res.json({
            clientSecret: paymentIntent.client_secret,
            orderId: checkoutData.id,
            totalAmount: checkoutData.totalAmount,
            currency: storeCurrency,
            expiresAt: checkoutData.expiresAt,
        });
    } catch (error: any) {
        const classified = classifyCheckoutError(error);
        console.error('[Checkout] Session creation error:', {
            statusCode: classified.statusCode,
            error: sanitizeErrorForLog(error),
        });
        return res.status(classified.statusCode).json({ error: classified.message });
    } finally {
        if (checkoutLockKey && checkoutLockToken) {
            await releaseRedisLock(checkoutLockKey, checkoutLockToken);
        }
    }
};

/**
 * Explicitly cancels an unpaid pending checkout session when a shopper chooses to
 * edit shipping details / cart items or abandon checkout, immediately cancelling
 * the Stripe PaymentIntent and releasing reserved stock (M1, H2).
 */
export const cancelCheckoutSession = async (req: Request, res: Response) => {
    let checkoutLockKey: string | null = null;
    let checkoutLockToken: string | null = null;
    try {
        const orderId = String(req.params.orderId || '').trim();
        if (!UUID_REGEX.test(orderId)) {
            return res.status(400).json({ error: 'Invalid order identifier' });
        }

        const customerId = req.customer?.id;
        const guestSessionId =
            typeof req.body?.guestSessionId === 'string' && GUEST_SESSION_REGEX.test(req.body.guestSessionId)
                ? req.body.guestSessionId
                : undefined;

        if (!customerId && !guestSessionId) {
            return res.status(403).json({ error: 'Not authorized to cancel this checkout session' });
        }

        // Serialize cancel against concurrent checkout session creation for the same shopper (H2)
        const shopperLockId = customerId ? `customer:${customerId}` : `guest:${guestSessionId}`;
        const lockKey = `checkout_lock:${shopperLockId}`;
        const lockResult = await acquireRedisLock(lockKey, CHECKOUT_LOCK_TTL_SECONDS);
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return res.status(409).json({
                    error: 'Another checkout operation is already in progress. Please wait a moment and try again.',
                });
            }
            console.error('[Checkout] Redis checkout lock unavailable during cancel:', {
                lockKey,
                error: sanitizeErrorForLog(lockResult.error),
            });
            return res.status(503).json({
                error: 'Unable to cancel checkout session right now. Please try again shortly.',
            });
        }
        checkoutLockKey = lockKey;
        checkoutLockToken = lockResult.token;

        const [order] = await db
            .select({
                id: orders.id,
                customerId: orders.customerId,
                status: orders.status,
                paymentStatus: orders.paymentStatus,
                stripePaymentIntentId: orders.stripePaymentIntentId,
            })
            .from(orders)
            .where(eq(orders.id, orderId))
            .limit(1);

        if (!order) {
            return res.status(404).json({ error: 'Checkout session not found' });
        }

        // Verify ownership: authenticated customer owns the order, OR guest holds the active Redis binding
        let authorized = false;
        if (customerId && order.customerId === customerId) {
            authorized = true;
        } else if (!customerId && order.customerId === null && guestSessionId) {
            const activeGuestOrderId = await redisClient.get(`guest_active_order:${guestSessionId}`);
            if (activeGuestOrderId === order.id) {
                authorized = true;
            }
        }

        if (!authorized) {
            return res.status(403).json({ error: 'Not authorized to cancel this checkout session' });
        }

        if (order.status === 'cancelled') {
            return res.json({ cancelled: true, orderId: order.id });
        }

        if (order.status !== 'pending' || !['unpaid', 'failed'].includes(order.paymentStatus)) {
            return res.status(409).json({
                error: 'This checkout session can no longer be cancelled because payment is already processing or completed.',
            });
        }

        if (order.stripePaymentIntentId) {
            const outcome = await cancelPaymentIntentSafely(order.stripePaymentIntentId, 'requested_by_customer');
            if (outcome === 'already_succeeded') {
                return res.status(409).json({
                    error: 'Payment has already completed for this order.',
                });
            }
            if (outcome === 'already_processing') {
                return res.status(409).json({
                    error: 'Payment is currently processing and cannot be cancelled until it settles or fails.',
                });
            }
            if (outcome === 'failed') {
                return res.status(503).json({
                    error: 'Unable to cancel the payment session with our payment processor right now. Please try again shortly.',
                });
            }
        }

        await releaseOrderReservationsAndCancel(order.id, 'canceled');

        if (!customerId && guestSessionId) {
            const cleanupPipe = redisClient.pipeline();
            cleanupPipe.del(`guest_active_order:${guestSessionId}`);
            cleanupPipe.srem(`guest_ip_pending_orders:${req.ip || 'unknown'}`, order.id);
            await cleanupPipe.exec().catch(() => {});
        }

        return res.json({ cancelled: true, orderId: order.id });
    } catch (error: any) {
        console.error('[Checkout] Cancel session error:', { error: sanitizeErrorForLog(error) });
        return res.status(500).json({ error: 'Unable to cancel checkout session right now.' });
    } finally {
        if (checkoutLockKey && checkoutLockToken) {
            await releaseRedisLock(checkoutLockKey, checkoutLockToken);
        }
    }
};

/**
 * Verifies the live Stripe PaymentIntent status AND local PostgreSQL order state
 * before `/checkout/success` shows confirmation or clears client cart state (C6).
 * Requires either the matching `clientSecret` capability token (from Stripe's redirect)
 * OR an authenticated customer session matching the order owner.
 */
export const getCheckoutStatus = async (req: Request, res: Response) => {
    try {
        const paymentIntentId = typeof req.query.paymentIntentId === 'string' ? req.query.paymentIntentId.trim() : '';
        const clientSecret = typeof req.query.clientSecret === 'string' ? req.query.clientSecret.trim() : '';

        if (!paymentIntentId || !PAYMENT_INTENT_ID_REGEX.test(paymentIntentId)) {
            return res.status(400).json({ error: 'Invalid payment intent identifier' });
        }

        // Fail fast before calling Stripe if neither a capability clientSecret nor an authenticated customer is present (L1)
        const authenticatedCustomerId = req.customer?.id;
        if (!clientSecret && !authenticatedCustomerId) {
            return res.status(403).json({ error: 'Unable to verify payment authorization' });
        }

        const stripe = getStripeClient();
        let paymentIntent: Stripe.PaymentIntent;
        try {
            paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
        } catch (err: any) {
            if (err?.statusCode === 404 || err?.code === 'resource_missing') {
                return res.status(404).json({ error: 'Payment session not found' });
            }
            throw err;
        }

        const [order] = await db
            .select({
                id: orders.id,
                customerId: orders.customerId,
                status: orders.status,
                paymentStatus: orders.paymentStatus,
                totalAmount: orders.totalAmount,
                currency: orders.currency,
            })
            .from(orders)
            .where(eq(orders.stripePaymentIntentId, paymentIntent.id))
            .limit(1);

        const secretMatches =
            Boolean(clientSecret) &&
            Boolean(paymentIntent.client_secret) &&
            timingSafeEqualStrings(clientSecret, paymentIntent.client_secret!);
        const ownerMatches = Boolean(authenticatedCustomerId && order?.customerId === authenticatedCustomerId);

        if (!secretMatches && !ownerMatches) {
            return res.status(403).json({ error: 'Unable to verify payment authorization' });
        }

        return res.json({
            paymentIntentId: paymentIntent.id,
            stripeStatus: paymentIntent.status,
            orderId: order?.id ?? null,
            orderStatus: order?.status ?? null,
            paymentStatus: order?.paymentStatus ?? null,
            totalAmount: order ? Number(order.totalAmount) : paymentIntent.amount,
            currency: order?.currency ?? paymentIntent.currency,
            isGuestOrder: order ? order.customerId === null : paymentIntent.metadata?.customerId === 'guest',
            lastPaymentError: paymentIntent.last_payment_error?.message ?? null,
        });
    } catch (error) {
        console.error('[Checkout] Status verification error:', {
            error: sanitizeErrorForLog(error),
        });
        return res.status(503).json({ error: 'Unable to verify payment status right now. Please try again shortly.' });
    }
};

type PostWebhookAction =
    | { type: 'none' }
    | {
          type: 'fulfilled';
          orderId: string;
          customerEmail: string | null;
          totalAmount: number;
          currency: string;
          items: OrderEmailItem[];
          shippingAddress: Record<string, any>;
          guestSessionId: string | null;
          purchasedItems: Array<{ productId: string; quantity: number }>;
      }
    | {
          type: 'auto_refund';
          reason: 'oversell' | 'payment_mismatch';
          orderId: string;
          paymentIntentId: string;
          amountReceived: number;
          currency: string;
          customerEmail: string | null;
      };

async function findOrderForPaymentIntent(
    tx: any,
    paymentIntentId: string,
    metadataOrderId?: string
): Promise<any | null> {
    const byPi = await tx.execute(sql`
        SELECT id, customer_id, stripe_payment_intent_id, stripe_charge_id, status, payment_status,
               currency, total_amount, refunded_amount, shipping_address
        FROM orders
        WHERE stripe_payment_intent_id = ${paymentIntentId}
        FOR UPDATE
    `);
    if (byPi.rows.length > 0) {
        return byPi.rows[0];
    }

    // Fallback ONLY if metadata.orderId is a valid UUID and the order has no conflicting PI ID
    if (metadataOrderId && UUID_REGEX.test(metadataOrderId)) {
        const byId = await tx.execute(sql`
            SELECT id, customer_id, stripe_payment_intent_id, stripe_charge_id, status, payment_status,
                   currency, total_amount, refunded_amount, shipping_address
            FROM orders
            WHERE id = ${metadataOrderId}::uuid
              AND (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id = ${paymentIntentId})
            FOR UPDATE
        `);
        if (byId.rows.length > 0) {
            if (!byId.rows[0].stripe_payment_intent_id) {
                await tx.execute(sql`
                    UPDATE orders
                    SET stripe_payment_intent_id = ${paymentIntentId}, updated_at = NOW()
                    WHERE id = ${byId.rows[0].id}::uuid
                `);
            }
            return byId.rows[0];
        }
    }

    return null;
}

async function findOrderForChargeOrPi(
    tx: any,
    paymentIntentId: string | null,
    chargeId: string | null
): Promise<any | null> {
    if (paymentIntentId) {
        const res = await tx.execute(sql`
            SELECT id, customer_id, stripe_payment_intent_id, stripe_charge_id, status, payment_status,
                   currency, total_amount, refunded_amount
            FROM orders
            WHERE stripe_payment_intent_id = ${paymentIntentId}
            FOR UPDATE
        `);
        if (res.rows.length > 0) return res.rows[0];
    }

    if (chargeId) {
        const res = await tx.execute(sql`
            SELECT id, customer_id, stripe_payment_intent_id, stripe_charge_id, status, payment_status,
                   currency, total_amount, refunded_amount
            FROM orders
            WHERE stripe_charge_id = ${chargeId}
            FOR UPDATE
        `);
        if (res.rows.length > 0) return res.rows[0];
    }

    return null;
}

export const stripeWebhook = async (req: Request, res: Response) => {
    const sig = req.headers['stripe-signature'];
    if (!sig || typeof sig !== 'string') {
        return res.status(400).send('Missing Stripe signature header');
    }

    let event: Stripe.Event;
    try {
        const stripe = getStripeClient();
        event = stripe.webhooks.constructEvent(req.body, sig, getStripeWebhookSecret());
    } catch (err: any) {
        console.warn('[Stripe Webhook] Signature verification failed:', err?.message);
        return res.status(400).send('Invalid webhook signature');
    }

    try {
        // Atomic transaction-scoped idempotency (C4):
        // Inserting into stripe_events INSIDE the same transaction guarantees that any
        // transient DB failure rolls back the idempotency row too, so Stripe retries succeed.
        const postAction: PostWebhookAction = await db.transaction(async (tx): Promise<PostWebhookAction> => {
            const claimed = await tx.execute(sql`
                INSERT INTO stripe_events (id, type, status)
                VALUES (${event.id}, ${event.type}, 'processed')
                ON CONFLICT (id) DO NOTHING
                RETURNING id
            `);

            if (claimed.rows.length === 0) {
                return { type: 'none' };
            }

            switch (event.type) {
                case 'payment_intent.succeeded': {
                    const paymentIntent = event.data.object as Stripe.PaymentIntent;
                    const order = await findOrderForPaymentIntent(
                        tx,
                        paymentIntent.id,
                        paymentIntent.metadata?.orderId
                    );

                    if (!order) {
                        console.warn(
                            `[Stripe Webhook] Ignoring payment_intent.succeeded for unknown order (pi=${paymentIntent.id})`
                        );
                        return { type: 'none' };
                    }

                    const latestChargeId =
                        typeof paymentIntent.latest_charge === 'string'
                            ? paymentIntent.latest_charge
                            : paymentIntent.latest_charge?.id || null;

                    // Idempotent terminal/post-payment guard (M1):
                    // Never re-fulfill, re-reserve, or resurrect an order already paid, refunded, disputed, or queued for auto-refund
                    if (
                        ['paid', 'partially_refunded', 'refunded', 'disputed', 'refund_required'].includes(
                            String(order.payment_status)
                        )
                    ) {
                        return { type: 'none' };
                    }

                    const expectedTotal = Number(order.total_amount);
                    const amountReceived = Number(paymentIntent.amount_received || paymentIntent.amount || 0);
                    const expectedCurrency = String(order.currency || 'usd').toLowerCase();
                    const actualCurrency = String(paymentIntent.currency || '').toLowerCase();

                    if (actualCurrency !== expectedCurrency || amountReceived < expectedTotal) {
                        console.error('[Stripe Webhook] CRITICAL amount/currency mismatch:', {
                            orderId: order.id,
                            paymentIntentId: paymentIntent.id,
                            expectedTotal,
                            amountReceived,
                            expectedCurrency,
                            actualCurrency,
                        });

                        // Immediately release any active inventory holds so stock is not leaked until sweeper runs (M1)
                        const mismatchReleased = await tx.execute(sql`
                            UPDATE inventory_reservations
                            SET status = 'released'
                            WHERE order_id = ${order.id}::uuid
                              AND status = 'reserved'
                            RETURNING product_id, quantity
                        `);
                        const mismatchRestoreByProduct = aggregateStockByProduct(
                            mismatchReleased.rows as Array<{ product_id: string; quantity: number }>
                        );
                        await restoreProductStockBatch(tx, mismatchRestoreByProduct);

                        await tx.execute(sql`
                            UPDATE orders
                            SET status = 'cancelled',
                                payment_status = 'refund_required',
                                stripe_charge_id = COALESCE(${latestChargeId}, stripe_charge_id),
                                cancelled_at = COALESCE(cancelled_at, NOW()),
                                updated_at = NOW()
                            WHERE id = ${order.id}::uuid
                        `);
                        return {
                            type: 'auto_refund',
                            reason: 'payment_mismatch',
                            orderId: String(order.id),
                            paymentIntentId: paymentIntent.id,
                            amountReceived,
                            currency: actualCurrency || expectedCurrency,
                            customerEmail: order.shipping_address?.email || null,
                        };
                    }

                    const orderItemsRes = await tx.execute(sql`
                        SELECT product_id, product_name_at_purchase, quantity, price_at_purchase
                        FROM order_items
                        WHERE order_id = ${order.id}::uuid
                        ORDER BY product_id ASC
                    `);
                    const itemsRows = orderItemsRes.rows as Array<{
                        product_id: string | null;
                        product_name_at_purchase: string;
                        quantity: number;
                        price_at_purchase: string | number;
                    }>;

                    // Transition strictly THIS order's active reservations to 'sold' (C2)
                    const soldRes = await tx.execute(sql`
                        UPDATE inventory_reservations
                        SET status = 'sold'
                        WHERE order_id = ${order.id}::uuid
                          AND status = 'reserved'
                        RETURNING id, product_id, quantity
                    `);

                    const expectedUnits = itemsRows.reduce((sum, r) => sum + Number(r.quantity), 0);
                    const soldUnits = (soldRes.rows as Array<{ quantity: number }>).reduce(
                        (sum, r) => sum + Number(r.quantity),
                        0
                    );

                    // Late-payment oversell safeguard (C1):
                    // If the order had already expired/been cancelled by the sweeper (so reservations were
                    // released), try to atomically re-reserve inside a SAVEPOINT. If out of stock, do NOT
                    // fulfill — keep cancelled and trigger an automatic full Stripe refund post-commit!
                    const needsReReservation = order.status === 'cancelled' || soldUnits < expectedUnits;
                    if (needsReReservation) {
                        let reReservedOk = true;
                        try {
                            await tx.transaction(async (spTx: any) => {
                                // First restore any partial reservations that were just flipped to 'sold' (batched — R2 L1)
                                if (soldRes.rows.length > 0) {
                                    const partialRows = soldRes.rows as Array<{
                                        id: string;
                                        product_id: string;
                                        quantity: number;
                                    }>;
                                    const partialIdsSql = sql.join(
                                        partialRows.map((p) => sql`${p.id}::uuid`),
                                        sql`, `
                                    );
                                    await spTx.execute(sql`
                                        UPDATE inventory_reservations
                                        SET status = 'released'
                                        WHERE id = ANY(ARRAY[${partialIdsSql}]::uuid[])
                                    `);
                                    await restoreProductStockBatch(spTx, aggregateStockByProduct(partialRows));
                                }

                                if (itemsRows.length === 0 || itemsRows.some((item) => !item.product_id)) {
                                    throw new Error('Product no longer exists');
                                }

                                const reReserveProductIdsSql = sql.join(
                                    itemsRows.map((item) => sql`${item.product_id}::uuid`),
                                    sql`, `
                                );
                                const reReserveQuantitiesSql = sql.join(
                                    itemsRows.map((item) => sql`${Number(item.quantity)}::integer`),
                                    sql`, `
                                );

                                const reReservedRes = await spTx.execute(sql`
                                    SELECT id, reserved_quantity
                                    FROM public.reserve_products_stock_batch(
                                        ARRAY[${reReserveProductIdsSql}]::uuid[],
                                        ARRAY[${reReserveQuantitiesSql}]::integer[]
                                    )
                                `);
                                const reReservedRows = reReservedRes.rows as Array<{
                                    id: string;
                                    reserved_quantity: number;
                                }>;
                                const soldReservationValues = sql.join(
                                    reReservedRows.map(
                                        (row) =>
                                            sql`(${order.id}::uuid, ${order.customer_id || null}, ${row.id}::uuid, ${Number(row.reserved_quantity)}, 'sold', NOW())`
                                    ),
                                    sql`, `
                                );
                                await spTx.execute(sql`
                                    INSERT INTO inventory_reservations (order_id, customer_id, product_id, quantity, status, expires_at)
                                    VALUES ${soldReservationValues}
                                `);
                            });
                        } catch (reReserveErr: any) {
                            reReservedOk = false;
                            console.warn(
                                `[Stripe Webhook] Late payment oversell detected for order ${order.id}; scheduling automatic refund:`,
                                reReserveErr?.message
                            );
                        }

                        if (!reReservedOk) {
                            // Release any partial reservations that might have been flipped before the savepoint (batched — R2 L1)
                            if (soldRes.rows.length > 0) {
                                const partialRows = soldRes.rows as Array<{
                                    id: string;
                                    product_id: string;
                                    quantity: number;
                                }>;
                                const partialIdsSql = sql.join(
                                    partialRows.map((p) => sql`${p.id}::uuid`),
                                    sql`, `
                                );
                                await tx.execute(sql`
                                    UPDATE inventory_reservations
                                    SET status = 'released'
                                    WHERE id = ANY(ARRAY[${partialIdsSql}]::uuid[])
                                `);
                                await restoreProductStockBatch(tx, aggregateStockByProduct(partialRows));
                            }

                            await tx.execute(sql`
                                UPDATE orders
                                SET status = 'cancelled',
                                    payment_status = 'refund_required',
                                    stripe_charge_id = COALESCE(${latestChargeId}, stripe_charge_id),
                                    cancelled_at = COALESCE(cancelled_at, NOW()),
                                    updated_at = NOW()
                                WHERE id = ${order.id}::uuid
                            `);

                            return {
                                type: 'auto_refund',
                                reason: 'oversell',
                                orderId: String(order.id),
                                paymentIntentId: paymentIntent.id,
                                amountReceived,
                                currency: expectedCurrency,
                                customerEmail: order.shipping_address?.email || null,
                            };
                        }
                    }

                    // Fulfill the order atomically
                    await tx.execute(sql`
                        UPDATE orders
                        SET status = 'processing',
                            payment_status = 'paid',
                            paid_at = COALESCE(paid_at, NOW()),
                            cancelled_at = NULL,
                            stripe_charge_id = COALESCE(${latestChargeId}, stripe_charge_id),
                            updated_at = NOW()
                        WHERE id = ${order.id}::uuid
                    `);

                    // Server-side cart cleanup (C6, M5):
                    // Subtract strictly the purchased quantities so extra units added in another tab are preserved.
                    const purchasedQtyByProduct = new Map<string, number>();
                    for (const row of itemsRows) {
                        if (!row.product_id) continue;
                        const qty = Number(row.quantity);
                        if (qty > 0) {
                            purchasedQtyByProduct.set(
                                row.product_id,
                                (purchasedQtyByProduct.get(row.product_id) || 0) + qty
                            );
                        }
                    }
                    const purchasedItems = Array.from(purchasedQtyByProduct.entries())
                        .map(([productId, quantity]) => ({ productId, quantity }))
                        .sort((a, b) => a.productId.localeCompare(b.productId));

                    if (order.customer_id && purchasedItems.length > 0) {
                        const purchasedValuesSql = sql.join(
                            purchasedItems.map(
                                ({ productId: pid, quantity: purchasedQty }) =>
                                    sql`(${pid}::uuid, ${purchasedQty}::integer)`
                            ),
                            sql`, `
                        );

                        // Single atomic CTE (R3 L1): decrements items with remaining qty and deletes
                        // fully-purchased items in ONE DB round-trip (replacing 2N sequential queries).
                        await tx.execute(sql`
                            WITH purchased(product_id, qty) AS (
                                VALUES ${purchasedValuesSql}
                            ),
                            decremented AS (
                                UPDATE cart_items ci
                                SET quantity = ci.quantity - p.qty
                                FROM purchased p
                                WHERE ci.customer_id = ${order.customer_id}::uuid
                                  AND ci.product_id = p.product_id
                                  AND ci.quantity > p.qty
                                RETURNING ci.product_id
                            )
                            DELETE FROM cart_items ci
                            USING purchased p
                            WHERE ci.customer_id = ${order.customer_id}::uuid
                              AND ci.product_id = p.product_id
                              AND ci.quantity <= p.qty
                              AND NOT EXISTS (
                                  SELECT 1
                                  FROM decremented d
                                  WHERE d.product_id = ci.product_id
                              )
                        `);
                    }

                    const guestSessionMeta = paymentIntent.metadata?.guestSessionId;
                    const validGuestSession =
                        typeof guestSessionMeta === 'string' && GUEST_SESSION_REGEX.test(guestSessionMeta)
                            ? guestSessionMeta
                            : null;

                    return {
                        type: 'fulfilled',
                        orderId: String(order.id),
                        customerEmail: order.shipping_address?.email || null,
                        totalAmount: expectedTotal,
                        currency: expectedCurrency,
                        items: itemsRows.map((r) => ({
                            productName: r.product_name_at_purchase,
                            quantity: Number(r.quantity),
                            unitPriceCents: Number(r.price_at_purchase),
                        })),
                        shippingAddress: order.shipping_address || {},
                        guestSessionId: validGuestSession,
                        purchasedItems,
                    };
                }

                case 'payment_intent.processing': {
                    // Delayed-notification payment methods (e.g. ACH/SEPA):
                    // Hold inventory while settlement clears so the 15-min sweeper does not release stock.
                    const paymentIntent = event.data.object as Stripe.PaymentIntent;
                    const order = await findOrderForPaymentIntent(
                        tx,
                        paymentIntent.id,
                        paymentIntent.metadata?.orderId
                    );
                    if (
                        order &&
                        order.status === 'pending' &&
                        ['unpaid', 'failed'].includes(String(order.payment_status))
                    ) {
                        await tx.execute(sql`
                            UPDATE orders
                            SET payment_status = 'processing',
                                updated_at = NOW()
                            WHERE id = ${order.id}::uuid
                        `);
                        await tx.execute(sql`
                            UPDATE inventory_reservations
                            SET expires_at = GREATEST(expires_at, NOW() + INTERVAL '7 days')
                            WHERE order_id = ${order.id}::uuid
                              AND status = 'reserved'
                        `);
                    }
                    return { type: 'none' };
                }

                case 'payment_intent.payment_failed': {
                    const paymentIntent = event.data.object as Stripe.PaymentIntent;
                    const order = await findOrderForPaymentIntent(
                        tx,
                        paymentIntent.id,
                        paymentIntent.metadata?.orderId
                    );
                    if (
                        order &&
                        order.status === 'pending' &&
                        ['unpaid', 'processing', 'failed'].includes(String(order.payment_status))
                    ) {
                        const wasAsyncProcessing = order.payment_status === 'processing';
                        await tx.execute(sql`
                            UPDATE orders
                            SET payment_status = 'failed',
                                updated_at = NOW()
                            WHERE id = ${order.id}::uuid
                        `);
                        // If a delayed async payment (ACH/SEPA) that extended expires_at to +7 days failed,
                        // clamp expires_at back down so the sweeper promptly restores stock (M2).
                        if (wasAsyncProcessing) {
                            await tx.execute(sql`
                                UPDATE inventory_reservations
                                SET expires_at = LEAST(expires_at, NOW() + INTERVAL '15 minutes')
                                WHERE order_id = ${order.id}::uuid
                                  AND status = 'reserved'
                            `);
                        }
                        console.warn('[Stripe Webhook] Payment attempt failed:', {
                            orderId: order.id,
                            paymentIntentId: paymentIntent.id,
                            reason: paymentIntent.last_payment_error?.code || 'unknown',
                            wasAsyncProcessing,
                        });
                    }
                    return { type: 'none' };
                }

                case 'payment_intent.canceled': {
                    const paymentIntent = event.data.object as Stripe.PaymentIntent;
                    const order = await findOrderForPaymentIntent(
                        tx,
                        paymentIntent.id,
                        paymentIntent.metadata?.orderId
                    );
                    if (order && order.status === 'pending') {
                        const releasedRows = await tx.execute(sql`
                            UPDATE inventory_reservations
                            SET status = 'released'
                            WHERE order_id = ${order.id}::uuid
                              AND status = 'reserved'
                            RETURNING product_id, quantity
                        `);

                        const restoreByProduct = aggregateStockByProduct(
                            releasedRows.rows as Array<{ product_id: string; quantity: number }>
                        );
                        await restoreProductStockBatch(tx, restoreByProduct);

                        await tx.execute(sql`
                            UPDATE orders
                            SET status = 'cancelled',
                                payment_status = 'canceled',
                                cancelled_at = COALESCE(cancelled_at, NOW()),
                                updated_at = NOW()
                            WHERE id = ${order.id}::uuid
                        `);
                    }
                    return { type: 'none' };
                }

                case 'charge.refunded': {
                    const charge = event.data.object as Stripe.Charge;
                    const piId =
                        typeof charge.payment_intent === 'string'
                            ? charge.payment_intent
                            : charge.payment_intent?.id || null;
                    const order = await findOrderForChargeOrPi(tx, piId, charge.id);
                    if (order) {
                        const orderTotal = Number(order.total_amount);
                        const existingRefunded = Number(order.refunded_amount || 0);
                        const incomingRefunded = Math.min(orderTotal, Math.max(0, Number(charge.amount_refunded || 0)));
                        const effectiveRefunded = Math.min(orderTotal, Math.max(existingRefunded, incomingRefunded));
                        const isFullRefund =
                            Boolean(charge.refunded) ||
                            effectiveRefunded >= orderTotal ||
                            order.payment_status === 'refunded';

                        if (!isFullRefund && effectiveRefunded <= 0) {
                            return { type: 'none' };
                        }

                        // Monotonic refund state guard (M1):
                        // Never regress 'refunded' -> 'partially_refunded' on out-of-order webhook delivery,
                        // and preserve an active 'disputed' flag unless the charge is now fully refunded.
                        const nextPaymentStatus =
                            order.payment_status === 'disputed' && !isFullRefund
                                ? 'disputed'
                                : isFullRefund
                                  ? 'refunded'
                                  : 'partially_refunded';

                        await tx.execute(sql`
                            UPDATE orders
                            SET payment_status = ${nextPaymentStatus},
                                refunded_amount = LEAST(total_amount, GREATEST(refunded_amount, ${effectiveRefunded})),
                                stripe_charge_id = COALESCE(stripe_charge_id, ${charge.id}),
                                status = CASE
                                    WHEN ${isFullRefund} AND status IN ('pending', 'processing') THEN 'cancelled'::order_status
                                    ELSE status
                                END,
                                cancelled_at = CASE
                                    WHEN ${isFullRefund} AND status IN ('pending', 'processing') THEN COALESCE(cancelled_at, NOW())
                                    ELSE cancelled_at
                                END,
                                updated_at = NOW()
                            WHERE id = ${order.id}::uuid
                        `);
                    }
                    return { type: 'none' };
                }

                case 'charge.dispute.created': {
                    const dispute = event.data.object as Stripe.Dispute;
                    const piId =
                        typeof dispute.payment_intent === 'string'
                            ? dispute.payment_intent
                            : dispute.payment_intent?.id || null;
                    const chargeId =
                        typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id || null;
                    const order = await findOrderForChargeOrPi(tx, piId, chargeId);
                    if (order) {
                        await tx.execute(sql`
                            UPDATE orders
                            SET payment_status = 'disputed',
                                stripe_charge_id = COALESCE(stripe_charge_id, ${chargeId}),
                                updated_at = NOW()
                            WHERE id = ${order.id}::uuid
                        `);
                        console.error('[Stripe Webhook] ALERT: Chargeback dispute opened on order:', {
                            orderId: order.id,
                            disputeId: dispute.id,
                            reason: dispute.reason,
                            amount: dispute.amount,
                        });
                    }
                    return { type: 'none' };
                }

                case 'charge.dispute.closed': {
                    const dispute = event.data.object as Stripe.Dispute;
                    const piId =
                        typeof dispute.payment_intent === 'string'
                            ? dispute.payment_intent
                            : dispute.payment_intent?.id || null;
                    const chargeId =
                        typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id || null;
                    const order = await findOrderForChargeOrPi(tx, piId, chargeId);
                    if (order) {
                        const orderTotal = Number(order.total_amount);
                        if (dispute.status === 'won') {
                            const restoredStatus =
                                Number(order.refunded_amount) >= orderTotal
                                    ? 'refunded'
                                    : Number(order.refunded_amount) > 0
                                      ? 'partially_refunded'
                                      : 'paid';
                            await tx.execute(sql`
                                UPDATE orders
                                SET payment_status = ${restoredStatus},
                                    updated_at = NOW()
                                WHERE id = ${order.id}::uuid
                            `);
                        } else if (dispute.status === 'lost') {
                            const lostAmount = Math.min(
                                orderTotal,
                                Math.max(Number(order.refunded_amount || 0), Number(dispute.amount || orderTotal))
                            );
                            await tx.execute(sql`
                                UPDATE orders
                                SET payment_status = 'refunded',
                                    refunded_amount = ${lostAmount},
                                    status = CASE
                                        WHEN status IN ('pending', 'processing') THEN 'cancelled'::order_status
                                        ELSE status
                                    END,
                                    cancelled_at = COALESCE(cancelled_at, NOW()),
                                    updated_at = NOW()
                                WHERE id = ${order.id}::uuid
                            `);
                        }
                    }
                    return { type: 'none' };
                }

                default:
                    return { type: 'none' };
            }
        });

        // Post-commit non-blocking side effects (failures never roll back a paid order or cause duplicate webhook loops)
        if (postAction.type === 'fulfilled') {
            if (postAction.guestSessionId) {
                // Atomically clear guest_active_order only if it still points to this fulfilled order (L4)
                await releaseRedisLock(`guest_active_order:${postAction.guestSessionId}`, postAction.orderId);
            }
            if (postAction.guestSessionId && postAction.purchasedItems.length > 0) {
                const guestCartKey = `guest_cart:${postAction.guestSessionId}`;
                try {
                    const currentCart = await redisClient.hgetall(guestCartKey);
                    const pipe = redisClient.pipeline();
                    let hasCommands = false;
                    for (const { productId, quantity: purchasedQty } of postAction.purchasedItems) {
                        const rawEntry = currentCart[productId];
                        if (!rawEntry) continue;
                        try {
                            const parsed = JSON.parse(rawEntry);
                            const currentQty = Number(parsed?.quantity || 0);
                            const remaining = currentQty - purchasedQty;
                            if (remaining > 0) {
                                pipe.hset(guestCartKey, productId, JSON.stringify({ ...parsed, quantity: remaining }));
                            } else {
                                pipe.hdel(guestCartKey, productId);
                            }
                            hasCommands = true;
                        } catch {
                            pipe.hdel(guestCartKey, productId);
                            hasCommands = true;
                        }
                    }
                    if (hasCommands) {
                        await pipe.exec();
                    }
                } catch (err) {
                    console.error('[Stripe Webhook] Guest cart cleanup failed:', {
                        orderId: postAction.orderId,
                        error: sanitizeErrorForLog(err),
                    });
                }
            }
            if (postAction.customerEmail) {
                sendOrderConfirmationEmail(
                    postAction.customerEmail,
                    postAction.orderId,
                    postAction.totalAmount,
                    postAction.currency,
                    postAction.items,
                    postAction.shippingAddress
                ).catch((err) =>
                    console.error('[Stripe Webhook] Confirmation email failed:', {
                        orderId: postAction.orderId,
                        error: sanitizeErrorForLog(err),
                    })
                );
            }
            console.log('[Stripe Webhook] Fulfilled order:', {
                eventId: event.id,
                orderId: postAction.orderId,
            });
        } else if (postAction.type === 'auto_refund') {
            try {
                const stripe = getStripeClient();
                const isMismatch = postAction.reason === 'payment_mismatch';
                await stripe.refunds.create(
                    {
                        payment_intent: postAction.paymentIntentId,
                        reason: 'requested_by_customer',
                        metadata: {
                            orderId: postAction.orderId,
                            autoRefundReason: isMismatch
                                ? 'amount_or_currency_mismatch'
                                : 'inventory_expired_oversell',
                        },
                    },
                    {
                        idempotencyKey: isMismatch
                            ? `mismatch_refund_${postAction.orderId}`
                            : `oversell_refund_${postAction.orderId}`,
                    }
                );

                await db.execute(sql`
                    UPDATE orders
                    SET payment_status = 'refunded',
                        refunded_amount = LEAST(total_amount, ${postAction.amountReceived}),
                        updated_at = NOW()
                    WHERE id = ${postAction.orderId}::uuid
                `);

                if (postAction.customerEmail) {
                    const sendNotice = isMismatch
                        ? sendPaymentMismatchAutoRefundEmail(
                              postAction.customerEmail,
                              postAction.orderId,
                              postAction.amountReceived,
                              postAction.currency
                          )
                        : sendOversellAutoRefundEmail(
                              postAction.customerEmail,
                              postAction.orderId,
                              postAction.amountReceived,
                              postAction.currency
                          );
                    sendNotice.catch((err) =>
                        console.error('[Stripe Webhook] Auto-refund email failed:', {
                            orderId: postAction.orderId,
                            reason: postAction.reason,
                            error: sanitizeErrorForLog(err),
                        })
                    );
                }
            } catch (refundErr) {
                // Order stays flagged as payment_status = 'refund_required' for immediate manual ops review
                console.error('[Stripe Webhook] CRITICAL automatic refund failed:', {
                    eventId: event.id,
                    orderId: postAction.orderId,
                    reason: postAction.reason,
                    paymentIntentId: postAction.paymentIntentId,
                    error: sanitizeErrorForLog(refundErr),
                });
            }
        }

        return res.status(200).json({ received: true });
    } catch (err) {
        console.error('[Stripe Webhook] Processing failed (rolled back for retry):', {
            eventId: event.id,
            eventType: event.type,
            error: sanitizeErrorForLog(err),
        });
        return res.status(500).end();
    }
};

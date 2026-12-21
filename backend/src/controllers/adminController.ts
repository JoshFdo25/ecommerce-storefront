import { Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';
import { customers, customerProfiles, staffUsers, orders, staffAuditLogs } from '../db/schema';
import { eq, sql, desc, and, or, inArray, isNotNull } from 'drizzle-orm';
import { redisClient, acquireRedisLock, releaseRedisLock } from '../lib/redis';
import { sendEmail, EmailDeliveryError } from '../lib/email';
import { revokeAllCustomerSessions, revokeAllStaffSessions } from '../lib/sessions';
import { recordStaffAuditLog } from '../lib/audit';
import { withStaffTransaction, aggregateStockByProduct, restoreProductStockBatch } from '../db/utils';
import {
    getStripeClient,
    cancelPaymentIntentSafely,
    getStoreCurrency,
    sanitizeErrorForLog,
    PLACED_ORDER_PAYMENT_STATUSES,
} from '../lib/stripe';

const PAID_PAYMENT_STATUSES = new Set(['paid', 'partially_refunded']);
const ORDER_MUTATION_LOCK_TTL_SECONDS = 30;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatSafeAdminStripeRefundError(stripeErr: any, fallbackMessage: string): string {
    const code = String(stripeErr?.code || '').toLowerCase();
    switch (code) {
        case 'charge_already_refunded':
            return 'This payment has already been refunded in Stripe. Please refresh the order.';
        case 'charge_disputed':
            return 'This payment is currently under dispute and cannot be refunded directly.';
        case 'expired_or_canceled_card':
            return 'Refund could not be processed because the customer’s card is expired or canceled.';
        case 'insufficient_funds':
            return 'Stripe balance has insufficient funds to process this refund right now.';
        default:
            return fallbackMessage;
    }
}

class OrderConcurrencyError extends Error {
    constructor(
        public readonly statusCode: number,
        message: string
    ) {
        super(message);
        this.name = 'OrderConcurrencyError';
    }
}

type OrderStatusValue = 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled';

function buildOrderRefundIdempotencyKey(orderId: string, alreadyRefundedCents: number, refundAmountCents: number): string {
    return `order_refund_${orderId}_${alreadyRefundedCents}_${refundAmountCents}`;
}

export const getAnalytics = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        // Only count genuinely paid orders & net retained revenue (excludes unpaid/abandoned
        // 'pending' orders, fully refunded orders, and lost chargebacks) (C7, R2 M3).
        // Filtering in WHERE with COUNT(*) enables a pure Index-Only Scan on idx_orders_revenue_analytics.
        const result = await withStaffTransaction(staffId, async (tx) => {
            return await tx.execute(sql`
                SELECT
                    COUNT(*) AS total_orders,
                    COALESCE(SUM(GREATEST(total_amount - refunded_amount, 0)), 0) AS total_revenue
                FROM orders
                WHERE payment_status IN ('paid', 'partially_refunded')
            `);
        });

        const analytics = result.rows[0];

        return res.json({
            totalOrders: Number(analytics?.total_orders || 0),
            totalRevenue: Number(analytics?.total_revenue || 0),
            currency: getStoreCurrency(),
        });
    } catch (error) {
        console.error('Analytics Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getOrders = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const hasPaginationParams = req.query.page !== undefined || req.query.limit !== undefined;
        const rawPage = Number(req.query.page ?? 1);
        const rawLimit = Number(req.query.limit ?? 20);
        const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
        const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 20;
        const offset = (page - 1) * limit;

        const statusFilter = typeof req.query.status === 'string' && ['pending', 'processing', 'shipped', 'delivered', 'cancelled'].includes(req.query.status)
            ? (req.query.status as 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled')
            : undefined;
        const rawPaymentFilter = typeof req.query.paymentStatus === 'string' ? req.query.paymentStatus.trim() : undefined;
        const isPlacedOnlyFilter = rawPaymentFilter === 'placed';
        const paymentStatusFilter =
            rawPaymentFilter &&
            [
                'unpaid', 'processing', 'paid', 'failed', 'canceled', 'partially_refunded', 'refunded', 'disputed', 'refund_required'
            ].includes(rawPaymentFilter)
                ? rawPaymentFilter
                : undefined;

        const conditions = [];
        if (statusFilter) conditions.push(eq(orders.status, statusFilter));
        if (isPlacedOnlyFilter) {
            conditions.push(
                or(
                    inArray(orders.paymentStatus, [...PLACED_ORDER_PAYMENT_STATUSES]),
                    isNotNull(orders.paidAt)
                )
            );
        } else if (paymentStatusFilter) {
            conditions.push(eq(orders.paymentStatus, paymentStatusFilter));
        }
        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

        const { rows: allOrders, total } = await withStaffTransaction(staffId, async (tx) => {
            const rows = await tx.query.orders.findMany({
                where: whereClause,
                with: {
                    customer: {
                        columns: { email: true }
                    },
                    items: true,
                },
                orderBy: [desc(orders.createdAt)],
                limit: hasPaginationParams ? limit : 50,
                offset: hasPaginationParams ? offset : 0,
            });

            const [countRes] = await tx
                .select({ count: sql<number>`cast(count(*) as integer)` })
                .from(orders)
                .where(whereClause);

            return { rows, total: countRes?.count || 0 };
        });

        // Provide user object for backwards compatibility with admin frontend
        const formattedOrders = allOrders.map((order: any) => ({
            ...order,
            user: order.customer ? { email: order.customer.email } : null
        }));

        if (hasPaginationParams) {
            return res.json({
                orders: formattedOrders,
                total,
                page,
                limit,
                totalPages: Math.max(1, Math.ceil(total / limit)),
            });
        }

        return res.json(formattedOrders);
    } catch (error) {
        console.error('Get Orders Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateOrderStatus = async (req: Request, res: Response) => {
    let lockKey: string | null = null;
    let lockToken: string | null = null;
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid order ID format' });
        }

        const { status } = req.body;

        if (!['pending', 'processing', 'shipped', 'delivered', 'cancelled'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status' });
        }

        // Acquire per-order distributed mutex to serialize concurrent status/cancel/refund mutations (H1)
        const mutationLockKey = `order_mutation_lock:${id}`;
        const lockResult = await acquireRedisLock(mutationLockKey, ORDER_MUTATION_LOCK_TTL_SECONDS);
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return res.status(409).json({
                    error: 'Another status update or refund is already in progress for this order. Please wait a moment and try again.',
                });
            }
            console.error('[Admin] Redis order mutation lock unavailable:', {
                orderId: id,
                error: sanitizeErrorForLog(lockResult.error),
            });
            return res.status(503).json({
                error: 'Order mutation service is temporarily unavailable. Please try again shortly.',
            });
        }
        lockKey = mutationLockKey;
        lockToken = lockResult.token;

        const [currentOrder] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.select().from(orders).where(eq(orders.id, id)).limit(1);
        });

        if (!currentOrder) {
            return res.status(404).json({ error: 'Order not found' });
        }

        if (currentOrder.status === status) {
            return res.json(currentOrder);
        }

        // Enforce order fulfillment state machine & payment status invariants (C5)
        if (currentOrder.status === 'cancelled') {
            return res.status(400).json({ error: 'Cancelled orders cannot be reopened' });
        }
        if (currentOrder.status === 'delivered') {
            return res.status(400).json({
                error: status === 'cancelled'
                    ? 'Delivered orders cannot be cancelled directly; issue a refund instead'
                    : 'Delivered orders cannot be moved to an earlier status',
            });
        }
        if (status === 'pending') {
            return res.status(400).json({ error: 'Orders cannot be reverted to pending status' });
        }
        if (['processing', 'shipped', 'delivered'].includes(status)) {
            if (currentOrder.paymentStatus === 'disputed') {
                return res.status(400).json({ error: 'Cannot fulfill an order with an active payment dispute' });
            }
            if (!PAID_PAYMENT_STATUSES.has(currentOrder.paymentStatus)) {
                return res.status(400).json({ error: 'Cannot fulfill an order whose payment has not succeeded' });
            }
        }

        // Standard fulfillment transition (processing -> shipped -> delivered)
        // Re-lock row FOR UPDATE to serialize against Stripe webhooks (e.g. dispute/refund) (H1)
        if (status !== 'cancelled') {
            const updatedOrder = await withStaffTransaction(staffId, async (tx) => {
                const lockedRes = await tx.execute(sql`
                    SELECT id, status, payment_status
                    FROM orders
                    WHERE id = ${id}::uuid
                    FOR UPDATE
                `);
                const locked = lockedRes.rows[0] as { id: string; status: string; payment_status: string } | undefined;
                if (!locked) {
                    throw new OrderConcurrencyError(404, 'Order not found');
                }
                if (
                    locked.status !== currentOrder.status ||
                    locked.status === 'cancelled' ||
                    locked.status === 'delivered' ||
                    locked.payment_status === 'disputed' ||
                    !PAID_PAYMENT_STATUSES.has(locked.payment_status)
                ) {
                    throw new OrderConcurrencyError(
                        409,
                        'Order status or payment state changed concurrently. Please refresh and try again.'
                    );
                }

                const [updated] = await tx.update(orders)
                    .set({ status: status as OrderStatusValue, updatedAt: new Date() })
                    .where(eq(orders.id, id))
                    .returning();
                return updated;
            });

            if (!updatedOrder) {
                return res.status(404).json({ error: 'Order not found' });
            }

            await recordStaffAuditLog(req, {
                action: 'order.status.updated',
                targetType: 'order',
                targetId: updatedOrder.id,
                metadata: { previousStatus: currentOrder.status, status },
            });

            return res.json(updatedOrder);
        }

        // Cancellation path: block disputed or in-flight processing payments upfront (H1, H2)
        if (currentOrder.paymentStatus === 'disputed') {
            return res.status(400).json({
                error: 'Cannot cancel an order with an active payment dispute. Resolve the dispute in Stripe first.',
            });
        }
        if (currentOrder.paymentStatus === 'processing') {
            return res.status(409).json({
                error: 'Payment is currently processing with the customer’s bank and cannot be cancelled until it settles or fails.',
            });
        }

        // Synchronize with Stripe (cancel PI if unpaid; refund if paid) & restock unshipped inventory
        let stripeRefundId: string | null = null;
        let newlyRefundedAmount = 0;
        const alreadyRefunded = Number(currentOrder.refundedAmount || 0);
        let nextPaymentStatus = currentOrder.paymentStatus;
        let nextRefundedAmount = alreadyRefunded;

        const isPaid = PAID_PAYMENT_STATUSES.has(currentOrder.paymentStatus) || currentOrder.paymentStatus === 'refund_required';
        const wasAlreadyRefunded = currentOrder.paymentStatus === 'refunded';

        if (isPaid) {
            const remainingRefundable = Number(currentOrder.totalAmount) - alreadyRefunded;
            if (remainingRefundable > 0 && currentOrder.stripePaymentIntentId) {
                try {
                    const stripe = getStripeClient();
                    const refund = await stripe.refunds.create(
                        {
                            payment_intent: currentOrder.stripePaymentIntentId,
                            amount: remainingRefundable,
                            reason: 'requested_by_customer',
                            metadata: {
                                orderId: currentOrder.id,
                                refundedByStaffId: staffId,
                            },
                        },
                        {
                            idempotencyKey: buildOrderRefundIdempotencyKey(
                                currentOrder.id,
                                alreadyRefunded,
                                remainingRefundable
                            ),
                        }
                    );
                    stripeRefundId = refund.id;
                    newlyRefundedAmount = remainingRefundable;
                    nextRefundedAmount = Number(currentOrder.totalAmount);
                    nextPaymentStatus = 'refunded';
                } catch (stripeErr: any) {
                    console.error('[Admin] Stripe refund failed while cancelling order:', {
                        orderId: currentOrder.id,
                        error: sanitizeErrorForLog(stripeErr),
                    });
                    return res.status(502).json({
                        error: formatSafeAdminStripeRefundError(
                            stripeErr,
                            'Failed to process Stripe refund; order was not cancelled.'
                        ),
                    });
                }
            } else {
                nextPaymentStatus = 'refunded';
            }
        } else if (wasAlreadyRefunded) {
            nextPaymentStatus = 'refunded';
        } else {
            if (currentOrder.stripePaymentIntentId) {
                const cancelOutcome = await cancelPaymentIntentSafely(
                    currentOrder.stripePaymentIntentId,
                    'requested_by_customer'
                );
                if (cancelOutcome === 'already_succeeded') {
                    return res.status(409).json({
                        error: 'Payment just completed for this order. Refresh the order and issue a refund instead.',
                    });
                }
                if (cancelOutcome === 'already_processing') {
                    return res.status(409).json({
                        error: 'Payment is currently processing with the customer’s bank and cannot be cancelled until it settles or fails.',
                    });
                }
                if (cancelOutcome === 'failed') {
                    return res.status(503).json({
                        error: 'Unable to cancel the payment with Stripe right now; order was not cancelled. Please try again shortly.',
                    });
                }
            }
            nextPaymentStatus = 'canceled';
        }

        const { updatedOrder, restockedUnits } = await withStaffTransaction(staffId, async (tx) => {
            const lockedRes = await tx.execute(sql`
                SELECT id, status, payment_status, total_amount, refunded_amount, cancelled_at
                FROM orders
                WHERE id = ${id}::uuid
                FOR UPDATE
            `);
            const lockedOrder = lockedRes.rows[0] as
                | {
                      id: string;
                      status: OrderStatusValue;
                      payment_status: string;
                      total_amount: number;
                      refunded_amount: number;
                      cancelled_at: Date | null;
                  }
                | undefined;

            if (!lockedOrder) {
                throw new OrderConcurrencyError(404, 'Order not found');
            }

            // If we took the unpaid cancellation path, abort if a webhook just paid/disputed/started processing it
            if (!isPaid && !wasAlreadyRefunded) {
                if (
                    lockedOrder.status !== currentOrder.status ||
                    PAID_PAYMENT_STATUSES.has(lockedOrder.payment_status) ||
                    lockedOrder.payment_status === 'processing' ||
                    lockedOrder.payment_status === 'disputed'
                ) {
                    throw new OrderConcurrencyError(
                        409,
                        'Order payment or fulfillment state changed concurrently. Please refresh and try again.'
                    );
                }
            }

            const lockedTotal = Number(lockedOrder.total_amount);
            const lockedRefunded = Number(lockedOrder.refunded_amount || 0);
            const effectiveRefundedAmount = Math.min(lockedTotal, Math.max(lockedRefunded, nextRefundedAmount));
            const effectivePaymentStatus =
                isPaid || wasAlreadyRefunded
                    ? effectiveRefundedAmount >= lockedTotal
                        ? 'refunded'
                        : 'partially_refunded'
                    : nextPaymentStatus;

            // Only restock if the live locked order is still unshipped and unchanged from our pre-Stripe snapshot (H1)
            const canRestock =
                lockedOrder.status === currentOrder.status &&
                (lockedOrder.status === 'pending' || lockedOrder.status === 'processing');
            const canCancelOrder =
                lockedOrder.status === currentOrder.status &&
                (lockedOrder.status === 'pending' ||
                    lockedOrder.status === 'processing' ||
                    lockedOrder.status === 'shipped');
            const effectiveOrderStatus: OrderStatusValue = canCancelOrder ? 'cancelled' : lockedOrder.status;

            let totalRestocked = 0;
            if (canRestock) {
                const targetStatuses = lockedOrder.status === 'pending' ? ['reserved'] : ['reserved', 'sold'];
                const released = await tx.execute(sql`
                    UPDATE inventory_reservations
                    SET status = 'released'
                    WHERE order_id = ${id}::uuid
                      AND status = ANY(ARRAY[${sql.join(targetStatuses.map((s) => sql`${s}::reservation_status`), sql`, `)}])
                    RETURNING product_id, quantity
                `);

                const restoreByProduct = aggregateStockByProduct(
                    released.rows as Array<{ product_id: string; quantity: number }>
                );
                totalRestocked += await restoreProductStockBatch(tx, restoreByProduct);
            }

            const [updated] = await tx.update(orders)
                .set({
                    status: effectiveOrderStatus,
                    paymentStatus: effectivePaymentStatus,
                    refundedAmount: sql`LEAST(${orders.totalAmount}, GREATEST(${orders.refundedAmount}, ${effectiveRefundedAmount}))`,
                    cancelledAt:
                        effectiveOrderStatus === 'cancelled'
                            ? lockedOrder.cancelled_at || new Date()
                            : lockedOrder.cancelled_at,
                    updatedAt: new Date(),
                })
                .where(eq(orders.id, id))
                .returning();

            return { updatedOrder: updated, restockedUnits: totalRestocked };
        });

        if (!updatedOrder) {
            return res.status(404).json({ error: 'Order not found' });
        }

        await recordStaffAuditLog(req, {
            action: 'order.cancelled',
            targetType: 'order',
            targetId: updatedOrder.id,
            metadata: {
                previousStatus: currentOrder.status,
                stripeRefundId,
                refundedAmount: newlyRefundedAmount,
                restockedUnits,
            },
        });

        return res.json(updatedOrder);
    } catch (error) {
        if (error instanceof OrderConcurrencyError) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Update Order Status Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    } finally {
        if (lockKey && lockToken) {
            await releaseRedisLock(lockKey, lockToken);
        }
    }
};

export const refundOrder = async (req: Request, res: Response) => {
    let lockKey: string | null = null;
    let lockToken: string | null = null;
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid order ID format' });
        }

        const requestedAmount = req.body?.amount !== undefined ? Number(req.body.amount) : undefined;
        const reason = ['duplicate', 'fraudulent', 'requested_by_customer'].includes(req.body?.reason)
            ? (req.body.reason as 'duplicate' | 'fraudulent' | 'requested_by_customer')
            : 'requested_by_customer';
        const restock = Boolean(req.body?.restock);

        // Acquire per-order distributed mutex so concurrent refunds/cancellations/shipments cannot race (H1)
        const mutationLockKey = `order_mutation_lock:${id}`;
        const lockResult = await acquireRedisLock(mutationLockKey, ORDER_MUTATION_LOCK_TTL_SECONDS);
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return res.status(409).json({
                    error: 'Another status update or refund is already in progress for this order. Please wait a moment and try again.',
                });
            }
            console.error('[Admin] Redis order mutation lock unavailable during refund:', {
                orderId: id,
                error: sanitizeErrorForLog(lockResult.error),
            });
            return res.status(503).json({
                error: 'Refund processing service is temporarily unavailable. Please try again shortly.',
            });
        }
        lockKey = mutationLockKey;
        lockToken = lockResult.token;

        const [order] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.select().from(orders).where(eq(orders.id, id)).limit(1);
        });

        if (!order) {
            return res.status(404).json({ error: 'Order not found' });
        }
        if (!order.stripePaymentIntentId) {
            return res.status(400).json({ error: 'Order has no associated Stripe PaymentIntent' });
        }

        const alreadyRefunded = Number(order.refundedAmount || 0);
        const orderTotal = Number(order.totalAmount);
        const remainingRefundable = orderTotal - alreadyRefunded;

        if (remainingRefundable <= 0 || order.paymentStatus === 'refunded') {
            return res.status(400).json({ error: 'Order has already been fully refunded' });
        }
        if (!PAID_PAYMENT_STATUSES.has(order.paymentStatus) && order.paymentStatus !== 'refund_required') {
            return res.status(400).json({ error: 'Only paid orders can be refunded' });
        }

        const refundAmount = requestedAmount !== undefined ? requestedAmount : remainingRefundable;
        if (!Number.isInteger(refundAmount) || refundAmount <= 0 || refundAmount > remainingRefundable) {
            return res.status(400).json({
                error: `Refund amount must be an integer between 1 and ${remainingRefundable} minor units`,
            });
        }

        const stripe = getStripeClient();
        let refund;
        try {
            refund = await stripe.refunds.create(
                {
                    payment_intent: order.stripePaymentIntentId,
                    amount: refundAmount,
                    reason,
                    metadata: {
                        orderId: order.id,
                        refundedByStaffId: staffId,
                    },
                },
                {
                    idempotencyKey: buildOrderRefundIdempotencyKey(order.id, alreadyRefunded, refundAmount),
                }
            );
        } catch (stripeErr: any) {
            console.error('[Admin] Stripe refund error:', {
                orderId: order.id,
                error: sanitizeErrorForLog(stripeErr),
            });
            return res.status(502).json({
                error: formatSafeAdminStripeRefundError(
                    stripeErr,
                    'Failed to process Stripe refund. Please verify the payment state in Stripe and try again.'
                ),
            });
        }

        const proposedTotalRefunded = alreadyRefunded + refundAmount;

        const { updatedOrder, restockedUnits, effectiveTotalRefunded, effectiveIsFullRefund } =
            await withStaffTransaction(staffId, async (tx) => {
                const lockedRes = await tx.execute(sql`
                    SELECT id, status, payment_status, total_amount, refunded_amount, cancelled_at
                    FROM orders
                    WHERE id = ${id}::uuid
                    FOR UPDATE
                `);
                const lockedOrder = lockedRes.rows[0] as
                    | {
                          id: string;
                          status: OrderStatusValue;
                          payment_status: string;
                          total_amount: number;
                          refunded_amount: number;
                          cancelled_at: Date | null;
                      }
                    | undefined;

                if (!lockedOrder) {
                    throw new OrderConcurrencyError(404, 'Order not found');
                }

                const lockedTotal = Number(lockedOrder.total_amount);
                const lockedRefunded = Number(lockedOrder.refunded_amount || 0);
                const computedTotalRefunded = Math.min(lockedTotal, Math.max(lockedRefunded, proposedTotalRefunded));
                const computedIsFullRefund = computedTotalRefunded >= lockedTotal;
                const nextPaymentStatus = computedIsFullRefund ? 'refunded' : 'partially_refunded';
                const nextOrderStatus: OrderStatusValue =
                    computedIsFullRefund && (lockedOrder.status === 'pending' || lockedOrder.status === 'processing')
                        ? 'cancelled'
                        : lockedOrder.status;

                // Never restock in-transit ('shipped') orders or orders whose fulfillment status changed mid-flight (H1)
                const canRestock =
                    computedIsFullRefund &&
                    restock &&
                    lockedOrder.status === order.status &&
                    (lockedOrder.status === 'pending' ||
                        lockedOrder.status === 'processing' ||
                        lockedOrder.status === 'delivered');

                let totalRestocked = 0;
                if (canRestock) {
                    const released = await tx.execute(sql`
                        UPDATE inventory_reservations
                        SET status = 'released'
                        WHERE order_id = ${id}::uuid
                          AND status IN ('reserved', 'sold')
                        RETURNING product_id, quantity
                    `);
                    const restoreByProduct = aggregateStockByProduct(
                        released.rows as Array<{ product_id: string; quantity: number }>
                    );
                    totalRestocked += await restoreProductStockBatch(tx, restoreByProduct);
                }

                const [updated] = await tx.update(orders)
                    .set({
                        status: nextOrderStatus,
                        paymentStatus: nextPaymentStatus,
                        refundedAmount: sql`LEAST(${orders.totalAmount}, GREATEST(${orders.refundedAmount}, ${computedTotalRefunded}))`,
                        cancelledAt:
                            nextOrderStatus === 'cancelled'
                                ? lockedOrder.cancelled_at || new Date()
                                : lockedOrder.cancelled_at,
                        updatedAt: new Date(),
                    })
                    .where(eq(orders.id, id))
                    .returning();

                return {
                    updatedOrder: updated,
                    restockedUnits: totalRestocked,
                    effectiveTotalRefunded: computedTotalRefunded,
                    effectiveIsFullRefund: computedIsFullRefund,
                };
            });

        if (!updatedOrder) {
            return res.status(404).json({ error: 'Order not found' });
        }

        await recordStaffAuditLog(req, {
            action: 'order.refunded',
            targetType: 'order',
            targetId: updatedOrder.id,
            metadata: {
                stripeRefundId: refund.id,
                refundAmount,
                totalRefunded: effectiveTotalRefunded,
                isFullRefund: effectiveIsFullRefund,
                reason,
                restockedUnits,
            },
        });

        return res.json({ order: updatedOrder, refundId: refund.id });
    } catch (error) {
        if (error instanceof OrderConcurrencyError) {
            return res.status(error.statusCode).json({ error: error.message });
        }
        console.error('Refund Order Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    } finally {
        if (lockKey && lockToken) {
            await releaseRedisLock(lockKey, lockToken);
        }
    }
};

function escapeSqlLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&');
}

export const getCustomers = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const hasPaginationParams =
            req.query.page !== undefined ||
            req.query.limit !== undefined ||
            req.query.search !== undefined;
        const rawPage = Number(req.query.page ?? 1);
        const rawLimit = Number(req.query.limit ?? 25);
        const page = Number.isFinite(rawPage) ? Math.max(1, Math.floor(rawPage)) : 1;
        const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 25;
        const offset = (page - 1) * limit;
        const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';

        const conditions = [eq(customers.isDeleted, false)];
        if (search) {
            const pattern = `%${escapeSqlLikePattern(search)}%`;
            conditions.push(
                sql`(
                    ${customers.email} ILIKE ${pattern} ESCAPE '\\'
                    OR ${customerProfiles.firstName} ILIKE ${pattern} ESCAPE '\\'
                    OR ${customerProfiles.lastName} ILIKE ${pattern} ESCAPE '\\'
                    OR (COALESCE(${customerProfiles.firstName}, '') || ' ' || COALESCE(${customerProfiles.lastName}, '')) ILIKE ${pattern} ESCAPE '\\'
                    OR ${customerProfiles.phone} ILIKE ${pattern} ESCAPE '\\'
                )`
            );
        }
        const whereClause = and(...conditions);

        const { rows, total } = await withStaffTransaction(staffId, async (tx) => {
            const customerRows = await tx
                .select({
                    id: customers.id,
                    email: customers.email,
                    isActive: customers.isActive,
                    isDeleted: customers.isDeleted,
                    createdAt: customers.createdAt,
                    updatedAt: customers.updatedAt,
                    profileId: customerProfiles.id,
                    profileFirstName: customerProfiles.firstName,
                    profileLastName: customerProfiles.lastName,
                    profilePhone: customerProfiles.phone,
                    profileAvatarUrl: customerProfiles.avatarUrl,
                })
                .from(customers)
                .leftJoin(customerProfiles, eq(customerProfiles.customerId, customers.id))
                .where(whereClause)
                .orderBy(desc(customers.createdAt), desc(customers.id))
                .limit(hasPaginationParams ? limit : 50)
                .offset(hasPaginationParams ? offset : 0);

            const [countRes] = search
                ? await tx
                    .select({ count: sql<number>`cast(count(*) as integer)` })
                    .from(customers)
                    .leftJoin(customerProfiles, eq(customerProfiles.customerId, customers.id))
                    .where(whereClause)
                : await tx
                    .select({ count: sql<number>`cast(count(*) as integer)` })
                    .from(customers)
                    .where(eq(customers.isDeleted, false));

            return { rows: customerRows, total: Number(countRes?.count || 0) };
        });

        const formattedCustomers = rows.map((row: any) => ({
            id: row.id,
            email: row.email,
            isActive: row.isActive,
            isDeleted: row.isDeleted,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
            profile: row.profileId
                ? {
                    id: row.profileId,
                    firstName: row.profileFirstName,
                    lastName: row.profileLastName,
                    phone: row.profilePhone,
                    avatarUrl: row.profileAvatarUrl,
                }
                : null,
        }));

        if (hasPaginationParams) {
            return res.json({
                customers: formattedCustomers,
                total,
                page,
                limit,
                totalPages: Math.max(1, Math.ceil(total / limit)),
            });
        }

        return res.json(formattedCustomers);
    } catch (error) {
        console.error('Get Customers Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteCustomer = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid customer ID format' });
        }

        const [deletedCustomer] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.update(customers)
                .set({ isDeleted: true, isActive: false, updatedAt: new Date() })
                .where(eq(customers.id, id))
                .returning({
                    id: customers.id,
                    email: customers.email,
                });
        });

        if (!deletedCustomer) {
            return res.status(404).json({ error: 'Customer not found' });
        }

        // Immediately revoke all active customer sessions (access + refresh tokens)
        await revokeAllCustomerSessions(id, true);

        await recordStaffAuditLog(req, {
            action: 'customer.banned',
            targetType: 'customer',
            targetId: deletedCustomer.id,
            metadata: { customerEmail: deletedCustomer.email },
        });

        return res.json({ message: 'Customer account deleted successfully' });
    } catch (error) {
        console.error('Delete Customer Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const createInvite = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const { role, permissions = [] } = req.body;
        const email = String(req.body.email).trim().toLowerCase();

        if (!['manager', 'admin'].includes(role)) {
            return res.status(400).json({ error: 'Role must be manager or admin' });
        }

        // Check if staff user already exists (enforced via admin RLS)
        const existingStaff = await withStaffTransaction(staffId, async (tx) => {
            return await tx
                .select({ id: staffUsers.id })
                .from(staffUsers)
                .where(eq(staffUsers.email, email))
                .limit(1);
        });

        if (existingStaff.length > 0) {
            return res.status(409).json({ error: 'A staff member with this email already exists' });
        }

        // Generate token
        const token = crypto.randomBytes(32).toString('hex');
        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

        // Store in Redis (48 hours)
        const invitePayload = {
            email,
            role,
            permissions: role === 'admin' ? [] : (permissions || [])
        };
        await redisClient.set(`invite_token:${hashedToken}`, JSON.stringify(invitePayload), 'EX', 172800);

        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
        const inviteLink = `${frontendUrl}/staff/invite/${token}`;

        try {
            await sendEmail({
                to: email,
                subject: 'You have been invited to Acme Store Staff',
                html: `<p>You have been invited to join Acme Store as a ${role}.</p>
                       <p>Click <a href="${inviteLink}">here</a> to create your account and set your password.</p>
                       <p>This link expires in 48 hours.</p>`
            });
        } catch (emailErr) {
            await redisClient.del(`invite_token:${hashedToken}`).catch(() => { });
            throw emailErr;
        }

        await recordStaffAuditLog(req, {
            action: 'staff.invite.created',
            targetType: 'invite',
            targetId: email,
            metadata: { role, permissions: role === 'admin' ? [] : (permissions || []) },
        });

        return res.status(200).json({ message: 'Invite sent successfully' });
    } catch (error) {
        if (error instanceof EmailDeliveryError) {
            return res.status(503).json({
                error: 'Unable to send staff invitation email right now. Please try again shortly.'
            });
        }
        console.error('Create Invite Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getMembers = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const members = await withStaffTransaction(staffId, async (tx) => {
            return await tx
                .select({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    permissions: staffUsers.permissions,
                    firstName: staffUsers.firstName,
                    lastName: staffUsers.lastName,
                    avatarUrl: staffUsers.avatarUrl,
                    isActive: staffUsers.isActive,
                    totpEnabled: staffUsers.totpEnabled,
                    createdAt: staffUsers.createdAt
                })
                .from(staffUsers)
                .orderBy(desc(staffUsers.createdAt))
                .limit(200);
        });

        return res.json(members);
    } catch (error) {
        console.error('Get Members Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateMember = async (req: Request, res: Response) => {
    try {
        const id = String(req.params.id || '').trim();
        const currentAdminId = req.staff?.id;
        if (!currentAdminId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid staff member ID format' });
        }
        const { role, permissions, isActive } = req.body;

        const txResult = await withStaffTransaction(currentAdminId, async (tx) => {
            const [targetMember] = await tx
                .select({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    permissions: staffUsers.permissions,
                    isActive: staffUsers.isActive,
                })
                .from(staffUsers)
                .where(eq(staffUsers.id, id))
                .limit(1);

            if (!targetMember) {
                return { status: 404 as const, error: 'Staff member not found' };
            }

            // Safeguard 1: Prevent admin from deactivating or demoting themselves
            if (targetMember.id === currentAdminId) {
                if (isActive === false) {
                    return { status: 400 as const, error: 'You cannot deactivate your own admin account' };
                }
                if (role && role !== 'admin') {
                    return { status: 400 as const, error: 'You cannot demote your own admin account' };
                }
            }

            // Safeguard 2: Ensure at least one active admin remains in the system
            if (targetMember.role === 'admin' && (role === 'manager' || isActive === false)) {
                const activeAdmins = await tx
                    .select({ id: staffUsers.id })
                    .from(staffUsers)
                    .where(and(eq(staffUsers.role, 'admin'), eq(staffUsers.isActive, true)));

                if (activeAdmins.length <= 1) {
                    return { status: 400 as const, error: 'Cannot modify the sole remaining active admin account' };
                }
            }

            const updateData: Record<string, unknown> = { updatedAt: new Date() };
            if (role !== undefined) updateData.role = role;
            if (isActive !== undefined) updateData.isActive = isActive;
            if (permissions !== undefined) {
                updateData.permissions = (role || targetMember.role) === 'admin' ? [] : permissions;
            }

            const [updatedMember] = await tx
                .update(staffUsers)
                .set(updateData)
                .where(eq(staffUsers.id, id))
                .returning({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    permissions: staffUsers.permissions,
                    firstName: staffUsers.firstName,
                    lastName: staffUsers.lastName,
                    avatarUrl: staffUsers.avatarUrl,
                    isActive: staffUsers.isActive,
                    totpEnabled: staffUsers.totpEnabled,
                    createdAt: staffUsers.createdAt
                });

            return { status: 200 as const, targetMember, updatedMember };
        });

        if (txResult.status !== 200) {
            return res.status(txResult.status).json({ error: txResult.error });
        }

        const { targetMember, updatedMember } = txResult;

        // Synchronize Redis Cache immediately using the persisted updatedMember state
        if (!updatedMember.isActive) {
            await revokeAllStaffSessions(id, true);
        }
        const pipeline = redisClient.pipeline();
        pipeline.set(`staff_active:${id}`, updatedMember.isActive ? '1' : '0', 'EX', 300);
        pipeline.set(`staff_role:${id}`, updatedMember.role, 'EX', 300);
        pipeline.set(`staff_permissions:${id}`, JSON.stringify(updatedMember.permissions || []), 'EX', 300);
        await pipeline.exec();

        await recordStaffAuditLog(req, {
            action: 'staff.member.updated',
            targetType: 'staff',
            targetId: updatedMember.id,
            metadata: {
                targetEmail: updatedMember.email,
                before: {
                    role: targetMember.role,
                    permissions: targetMember.permissions,
                    isActive: targetMember.isActive,
                },
                after: {
                    role: updatedMember.role,
                    permissions: updatedMember.permissions,
                    isActive: updatedMember.isActive,
                },
            },
        });

        return res.json(updatedMember);
    } catch (error) {
        console.error('Update Member Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteMember = async (req: Request, res: Response) => {
    try {
        const id = String(req.params.id || '').trim();
        const currentAdminId = req.staff?.id;
        if (!currentAdminId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid staff member ID format' });
        }

        if (id === currentAdminId) {
            return res.status(400).json({ error: 'You cannot deactivate your own admin account' });
        }

        const txResult = await withStaffTransaction(currentAdminId, async (tx) => {
            const [targetMember] = await tx
                .select({
                    id: staffUsers.id,
                    role: staffUsers.role,
                })
                .from(staffUsers)
                .where(eq(staffUsers.id, id))
                .limit(1);

            if (!targetMember) {
                return { status: 404 as const, error: 'Staff member not found' };
            }

            if (targetMember.role === 'admin') {
                const activeAdmins = await tx
                    .select({ id: staffUsers.id })
                    .from(staffUsers)
                    .where(and(eq(staffUsers.role, 'admin'), eq(staffUsers.isActive, true)));

                if (activeAdmins.length <= 1) {
                    return { status: 400 as const, error: 'Cannot deactivate the sole remaining active admin account' };
                }
            }

            const [deactivatedMember] = await tx
                .update(staffUsers)
                .set({ isActive: false, updatedAt: new Date() })
                .where(eq(staffUsers.id, id))
                .returning({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    isActive: staffUsers.isActive
                });

            return { status: 200 as const, deactivatedMember };
        });

        if (txResult.status !== 200) {
            return res.status(txResult.status).json({ error: txResult.error });
        }

        const { deactivatedMember } = txResult;

        await revokeAllStaffSessions(id, true);

        await recordStaffAuditLog(req, {
            action: 'staff.member.deactivated',
            targetType: 'staff',
            targetId: deactivatedMember.id,
            metadata: { targetEmail: deactivatedMember.email, role: deactivatedMember.role },
        });

        return res.json({ message: 'Staff member deactivated successfully', member: deactivatedMember });
    } catch (error) {
        console.error('Delete Member Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const resetMemberMfa = async (req: Request, res: Response) => {
    try {
        const id = String(req.params.id || '').trim();
        const currentAdminId = req.staff?.id;
        if (!currentAdminId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid staff member ID format' });
        }

        // Prevent admins from bypassing their own password + TOTP verification check on /staff/security
        if (id === currentAdminId) {
            return res.status(400).json({
                error: 'Use Security & 2FA settings to disable your own two-factor authentication',
            });
        }

        const [targetMember] = await withStaffTransaction(currentAdminId, async (tx) => {
            return await tx
                .select({
                    id: staffUsers.id,
                    email: staffUsers.email,
                    role: staffUsers.role,
                    totpEnabled: staffUsers.totpEnabled,
                })
                .from(staffUsers)
                .where(eq(staffUsers.id, id))
                .limit(1);
        });

        if (!targetMember) {
            return res.status(404).json({ error: 'Staff member not found' });
        }
        if (!targetMember.totpEnabled) {
            return res.status(400).json({ error: 'Two-factor authentication is not enabled for this staff member' });
        }

        // Credential columns (totp_secret_encrypted, totp_recovery_codes) are intentionally unwritable by storefront_rls
        await db
            .update(staffUsers)
            .set({
                totpEnabled: false,
                totpSecretEncrypted: null,
                totpRecoveryCodes: [],
                totpEnabledAt: null,
                updatedAt: new Date(),
            })
            .where(eq(staffUsers.id, targetMember.id));

        await redisClient.del(`staff_mfa_pending:${targetMember.id}`).catch(() => {});
        await revokeAllStaffSessions(targetMember.id, false);

        await recordStaffAuditLog(req, {
            action: 'staff.mfa.reset_by_admin',
            targetType: 'staff',
            targetId: targetMember.id,
            metadata: { targetEmail: targetMember.email, targetRole: targetMember.role },
        });

        return res.json({ message: 'Two-factor authentication reset successfully' });
    } catch (error) {
        console.error('Reset Member MFA Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getAuditLogs = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const rawLimit = Number(req.query.limit ?? 50);
        const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 50;
        const actionFilter = typeof req.query.action === 'string' && req.query.action.trim() ? req.query.action.trim() : null;
        const actorFilter = typeof req.query.actorStaffId === 'string' && req.query.actorStaffId.trim() ? req.query.actorStaffId.trim() : null;
        if (actorFilter && !UUID_REGEX.test(actorFilter)) {
            return res.status(400).json({ error: 'Invalid actor staff ID format' });
        }

        const logs = await withStaffTransaction(staffId, async (tx) => {
            const conditions = [];
            if (actionFilter) conditions.push(eq(staffAuditLogs.action, actionFilter));
            if (actorFilter) conditions.push(eq(staffAuditLogs.actorStaffId, actorFilter));

            return await tx
                .select()
                .from(staffAuditLogs)
                .where(conditions.length > 0 ? and(...conditions) : undefined)
                .orderBy(desc(staffAuditLogs.createdAt))
                .limit(limit);
        });

        return res.json(logs);
    } catch (error) {
        console.error('Get Audit Logs Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

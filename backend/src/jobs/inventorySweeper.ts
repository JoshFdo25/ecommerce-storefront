import cron from 'node-cron';
import { db } from '../db';
import { sql } from 'drizzle-orm';
import { acquireRedisLock, releaseRedisLock } from '../lib/redis';
import { cancelPaymentIntentSafely, sanitizeErrorForLog } from '../lib/stripe';

const SWEEPER_LOCK_KEY = 'sweeper:inventory:lock';
const SWEEPER_LOCK_TTL_SECONDS = 55;
const STRIPE_EVENTS_PRUNE_LOCK_KEY = 'sweeper:stripe_events_prune:lock';
const STRIPE_EVENTS_PRUNE_LOCK_TTL_SECONDS = 300;
const DEFAULT_STRIPE_EVENTS_RETENTION_DAYS = 90;

export interface SweepResult {
    skippedByLock: boolean;
    releasedReservations: number;
    cancelledOrders: number;
    cancelledPaymentIntents: number;
}

/**
 * Concurrency-safe, multi-instance-safe expired inventory reservation sweeper (C1).
 * 1. Acquires a short Redis distributed lock so scaled instances don't duplicate work.
 * 2. Inside a single PostgreSQL transaction, uses `FOR UPDATE OF ir SKIP LOCKED` and
 *    guards every update with `AND status = 'reserved' RETURNING ...` so it can NEVER
 *    overwrite a `'sold'` reservation or double-restock `products.stock_quantity`.
 * 3. Preserves reservations whose order has `payment_status = 'processing'` (async ACH/SEPA).
 * 4. Transitions expired pending orders to `'cancelled'` and cancels their Stripe
 *    PaymentIntents post-commit so late shoppers cannot be charged for resold stock.
 */
export async function sweepExpiredReservations(): Promise<SweepResult> {
    let lockToken: string | null = null;

    try {
        const lockResult = await acquireRedisLock(SWEEPER_LOCK_KEY, SWEEPER_LOCK_TTL_SECONDS);
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return {
                    skippedByLock: true,
                    releasedReservations: 0,
                    cancelledOrders: 0,
                    cancelledPaymentIntents: 0,
                };
            }
            // If Redis is temporarily unreachable, PostgreSQL FOR UPDATE SKIP LOCKED
            // still guarantees atomic single-restock safety.
            console.warn('[Sweeper] Redis lock unavailable, falling back to DB row locks:', {
                error: sanitizeErrorForLog(lockResult.error),
            });
        } else {
            lockToken = lockResult.token;
        }

        const dbResult = await db.transaction(async (tx) => {
            const expiredRes = await tx.execute(sql`
                SELECT ir.id, ir.order_id, ir.product_id, ir.quantity
                FROM inventory_reservations ir
                JOIN orders o ON o.id = ir.order_id
                WHERE ir.status = 'reserved'
                  AND ir.expires_at < NOW()
                  AND o.payment_status != 'processing'
                ORDER BY ir.product_id ASC, ir.id ASC
                FOR UPDATE OF ir SKIP LOCKED
            `);

            const restoreByProduct = new Map<string, number>();
            const affectedOrderIds = new Set<string>();
            const ordersToCancelOnStripe: Array<{ id: string; stripePaymentIntentId: string | null }> = [];
            let releasedCount = 0;

            for (const row of expiredRes.rows as Array<{
                id: string;
                order_id: string;
                product_id: string;
                quantity: number;
            }>) {
                // Guarded conditional UPDATE prevents overwriting a concurrent 'sold' transition
                const updated = await tx.execute(sql`
                    UPDATE inventory_reservations
                    SET status = 'released'
                    WHERE id = ${row.id}::uuid
                      AND status = 'reserved'
                    RETURNING product_id, quantity, order_id
                `);

                if (updated.rows.length > 0) {
                    const released = updated.rows[0] as {
                        product_id: string;
                        quantity: number;
                        order_id: string;
                    };
                    const qty = Number(released.quantity);
                    if (qty > 0) {
                        restoreByProduct.set(
                            released.product_id,
                            (restoreByProduct.get(released.product_id) || 0) + qty
                        );
                    }
                    affectedOrderIds.add(released.order_id);
                    releasedCount++;
                }
            }

            // Restore stock in deterministic product_id order (prevents deadlocks)
            for (const productId of Array.from(restoreByProduct.keys()).sort()) {
                const qty = restoreByProduct.get(productId)!;
                await tx.execute(sql`
                    UPDATE products
                    SET stock_quantity = stock_quantity + ${qty}
                    WHERE id = ${productId}::uuid
                `);
            }

            // Transition affected pending orders that have no remaining active/sold reservations to cancelled
            for (const orderId of affectedOrderIds) {
                const remaining = await tx.execute(sql`
                    SELECT 1
                    FROM inventory_reservations
                    WHERE order_id = ${orderId}::uuid
                      AND status IN ('reserved', 'sold')
                    LIMIT 1
                `);

                if (remaining.rows.length === 0) {
                    const cancelledOrder = await tx.execute(sql`
                        UPDATE orders
                        SET status = 'cancelled',
                            payment_status = CASE
                                WHEN payment_status IN ('unpaid', 'failed') THEN 'canceled'
                                ELSE payment_status
                            END,
                            cancelled_at = COALESCE(cancelled_at, NOW()),
                            updated_at = NOW()
                        WHERE id = ${orderId}::uuid
                          AND status = 'pending'
                        RETURNING id, stripe_payment_intent_id
                    `);

                    const cancelledRow = cancelledOrder.rows[0] as
                        | { id: string; stripe_payment_intent_id?: string | null }
                        | undefined;
                    if (cancelledRow) {
                        ordersToCancelOnStripe.push({
                            id: String(cancelledRow.id),
                            stripePaymentIntentId: cancelledRow.stripe_payment_intent_id
                                ? String(cancelledRow.stripe_payment_intent_id)
                                : null,
                        });
                    }
                }
            }

            // Secondary sweep (M4): cancel stale orphan 'pending' orders (>20m old) that have 0 active/sold reservations
            const orphanPendingRes = await tx.execute(sql`
                SELECT o.id, o.stripe_payment_intent_id
                FROM orders o
                WHERE o.status = 'pending'
                  AND o.payment_status IN ('unpaid', 'failed')
                  AND o.created_at < NOW() - INTERVAL '20 minutes'
                  AND NOT EXISTS (
                      SELECT 1
                      FROM inventory_reservations ir
                      WHERE ir.order_id = o.id
                        AND ir.status IN ('reserved', 'sold')
                  )
                FOR UPDATE OF o SKIP LOCKED
            `);

            const queuedOrderIds = new Set(ordersToCancelOnStripe.map((o) => o.id));
            for (const row of orphanPendingRes.rows as Array<{ id: string; stripe_payment_intent_id?: string | null }>) {
                const cancelledOrphan = await tx.execute(sql`
                    UPDATE orders
                    SET status = 'cancelled',
                        payment_status = 'canceled',
                        cancelled_at = COALESCE(cancelled_at, NOW()),
                        updated_at = NOW()
                    WHERE id = ${row.id}::uuid
                      AND status = 'pending'
                      AND payment_status IN ('unpaid', 'failed')
                    RETURNING id, stripe_payment_intent_id
                `);
                const orphanRow = cancelledOrphan.rows[0] as
                    | { id: string; stripe_payment_intent_id?: string | null }
                    | undefined;
                if (orphanRow && !queuedOrderIds.has(String(orphanRow.id))) {
                    queuedOrderIds.add(String(orphanRow.id));
                    ordersToCancelOnStripe.push({
                        id: String(orphanRow.id),
                        stripePaymentIntentId: orphanRow.stripe_payment_intent_id
                            ? String(orphanRow.stripe_payment_intent_id)
                            : null,
                    });
                }
            }

            return {
                releasedReservations: releasedCount,
                ordersToCancelOnStripe,
            };
        });

        // Cancel expired Stripe PaymentIntents post-commit (never hold DB locks across network calls)
        let cancelledPiCount = 0;
        for (const order of dbResult.ordersToCancelOnStripe) {
            if (!order.stripePaymentIntentId) continue;
            const outcome = await cancelPaymentIntentSafely(order.stripePaymentIntentId, 'abandoned');
            if (outcome === 'canceled' || outcome === 'already_canceled') {
                cancelledPiCount++;
            } else if (outcome === 'already_succeeded' || outcome === 'already_processing') {
                console.warn(
                    `[Sweeper] PaymentIntent ${order.stripePaymentIntentId} for expired order ${order.id} is ${outcome}; webhook oversell safeguard will handle re-reserve or auto-refund.`
                );
            }
        }

        if (dbResult.releasedReservations > 0 || dbResult.ordersToCancelOnStripe.length > 0) {
            console.log('[Sweeper] Released expired inventory / cancelled stale orders:', {
                releasedReservations: dbResult.releasedReservations,
                cancelledOrders: dbResult.ordersToCancelOnStripe.length,
                cancelledPaymentIntents: cancelledPiCount,
            });
        }

        return {
            skippedByLock: false,
            releasedReservations: dbResult.releasedReservations,
            cancelledOrders: dbResult.ordersToCancelOnStripe.length,
            cancelledPaymentIntents: cancelledPiCount,
        };
    } catch (error) {
        console.error('[Sweeper] Failed to run inventory sweeper:', {
            error: sanitizeErrorForLog(error),
        });
        return {
            skippedByLock: false,
            releasedReservations: 0,
            cancelledOrders: 0,
            cancelledPaymentIntents: 0,
        };
    } finally {
        if (lockToken) {
            await releaseRedisLock(SWEEPER_LOCK_KEY, lockToken);
        }
    }
}

export interface StripeEventsPruneResult {
    skippedByLock: boolean;
    deletedCount: number;
}

/**
 * Prunes processed `stripe_events` idempotency rows older than `retentionDays` (default 90 days)
 * to prevent unbounded table growth (Stripe only retries webhooks for up to 3 days) (L3).
 */
export async function pruneOldStripeEvents(
    retentionDays: number = DEFAULT_STRIPE_EVENTS_RETENTION_DAYS
): Promise<StripeEventsPruneResult> {
    const safeDays = Math.max(7, Math.floor(retentionDays));
    let lockToken: string | null = null;

    try {
        const lockResult = await acquireRedisLock(
            STRIPE_EVENTS_PRUNE_LOCK_KEY,
            STRIPE_EVENTS_PRUNE_LOCK_TTL_SECONDS
        );
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return { skippedByLock: true, deletedCount: 0 };
            }
            console.warn('[Sweeper] Redis lock unavailable for stripe_events pruning, running idempotent DELETE:', {
                error: sanitizeErrorForLog(lockResult.error),
            });
        } else {
            lockToken = lockResult.token;
        }

        const deleted = await db.execute(sql`
            DELETE FROM stripe_events
            WHERE created_at < NOW() - (${safeDays} * INTERVAL '1 day')
            RETURNING id
        `);
        const deletedCount = deleted.rows.length;

        if (deletedCount > 0) {
            console.log('[Sweeper] Pruned expired stripe_events idempotency rows:', {
                deletedCount,
                retentionDays: safeDays,
            });
        }

        return { skippedByLock: false, deletedCount };
    } catch (error) {
        console.error('[Sweeper] Failed to prune old stripe_events:', {
            error: sanitizeErrorForLog(error),
        });
        return { skippedByLock: false, deletedCount: 0 };
    } finally {
        if (lockToken) {
            await releaseRedisLock(STRIPE_EVENTS_PRUNE_LOCK_KEY, lockToken);
        }
    }
}

// Run every minute to check for expired reservations, and daily at 03:00 to prune >90-day stripe_events
export const startInventorySweeper = () => {
    cron.schedule('* * * * *', () => {
        sweepExpiredReservations().catch((err) =>
            console.error('[Sweeper] Unhandled error:', { error: sanitizeErrorForLog(err) })
        );
    });
    cron.schedule('0 3 * * *', () => {
        pruneOldStripeEvents(DEFAULT_STRIPE_EVENTS_RETENTION_DAYS).catch((err) =>
            console.error('[Sweeper] Unhandled stripe_events prune error:', {
                error: sanitizeErrorForLog(err),
            })
        );
    });
    console.log('Inventory Sweeper and daily Stripe event pruning cron jobs initialized.');
};

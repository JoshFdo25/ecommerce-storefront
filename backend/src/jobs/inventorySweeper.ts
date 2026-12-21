import cron, { type ScheduledTask } from 'node-cron';
import { db } from '../db';
import { aggregateStockByProduct, restoreProductStockBatch } from '../db/utils';
import { sql } from 'drizzle-orm';
import { acquireRedisLock, releaseRedisLock } from '../lib/redis';
import { cancelPaymentIntentSafely, sanitizeErrorForLog } from '../lib/stripe';

const SWEEPER_LOCK_KEY = 'sweeper:inventory:lock';
const SWEEPER_LOCK_TTL_SECONDS = 55;
const SWEEP_BATCH_LIMIT = 500;
const PRUNE_BATCH_SIZE = 5_000;
const PRUNE_MAX_BATCHES_PER_RUN = 50;
const STRIPE_EVENTS_PRUNE_LOCK_KEY = 'sweeper:stripe_events_prune:lock';
const STRIPE_EVENTS_PRUNE_LOCK_TTL_SECONDS = 300;
const DEFAULT_STRIPE_EVENTS_RETENTION_DAYS = 90;
const AUDIT_LOGS_PRUNE_LOCK_KEY = 'sweeper:staff_audit_logs_prune:lock';
const AUDIT_LOGS_PRUNE_LOCK_TTL_SECONDS = 300;
const DEFAULT_AUDIT_LOGS_RETENTION_DAYS = Math.max(
    30,
    Number.parseInt(process.env.STAFF_AUDIT_LOG_RETENTION_DAYS || '365', 10) || 365
);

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
            // 1. Atomically claim and release a bounded FIFO batch of expired reservations in ONE SQL round-trip (R3 M1).
            //    Ordering by (expires_at ASC, id ASC) aligns with idx_inventory_reservations_active_expiry.
            const releasedRes = await tx.execute(sql`
                WITH expired_targets AS (
                    SELECT ir.id
                    FROM inventory_reservations ir
                    JOIN orders o ON o.id = ir.order_id
                    WHERE ir.status = 'reserved'
                      AND ir.expires_at < NOW()
                      AND o.payment_status != 'processing'
                    ORDER BY ir.expires_at ASC, ir.id ASC
                    LIMIT ${SWEEP_BATCH_LIMIT}
                    FOR UPDATE OF ir SKIP LOCKED
                )
                UPDATE inventory_reservations ir
                SET status = 'released'
                FROM expired_targets et
                WHERE ir.id = et.id
                  AND ir.status = 'reserved'
                RETURNING ir.product_id, ir.quantity, ir.order_id
            `);

            const releasedRows = releasedRes.rows as Array<{
                product_id: string;
                quantity: number;
                order_id: string;
            }>;

            const releasedCount = releasedRows.length;
            const restoreByProduct = aggregateStockByProduct(releasedRows);
            const affectedOrderIds = Array.from(new Set(releasedRows.map((row) => String(row.order_id)))).sort();

            // 2. Restore all expired product stock in ONE deadlock-safe set-based SQL round-trip (R2 L1)
            await restoreProductStockBatch(tx, restoreByProduct);

            const ordersToCancelOnStripe: Array<{ id: string; stripePaymentIntentId: string | null }> = [];
            const queuedOrderIds = new Set<string>();

            const enqueueCancelledOrders = (
                rows: Array<{ id: string; stripe_payment_intent_id?: string | null }>
            ) => {
                for (const row of rows) {
                    const orderId = String(row.id);
                    if (queuedOrderIds.has(orderId)) continue;
                    queuedOrderIds.add(orderId);
                    ordersToCancelOnStripe.push({
                        id: orderId,
                        stripePaymentIntentId: row.stripe_payment_intent_id
                            ? String(row.stripe_payment_intent_id)
                            : null,
                    });
                }
            };

            // 3. Cancel all affected pending orders with no remaining active/sold reservations in ONE SQL round-trip (R3 M1)
            if (affectedOrderIds.length > 0) {
                const affectedOrderIdsSql = sql.join(
                    affectedOrderIds.map((orderId) => sql`${orderId}::uuid`),
                    sql`, `
                );

                const cancelledAffectedRes = await tx.execute(sql`
                    WITH candidate_orders AS (
                        SELECT o.id
                        FROM orders o
                        WHERE o.id = ANY(ARRAY[${affectedOrderIdsSql}]::uuid[])
                          AND o.status = 'pending'
                          AND o.payment_status != 'processing'
                          AND NOT EXISTS (
                              SELECT 1
                              FROM inventory_reservations ir
                              WHERE ir.order_id = o.id
                                AND ir.status IN ('reserved', 'sold')
                          )
                        ORDER BY o.id ASC
                        FOR UPDATE OF o SKIP LOCKED
                    )
                    UPDATE orders o
                    SET status = 'cancelled',
                        payment_status = CASE
                            WHEN o.payment_status IN ('unpaid', 'failed') THEN 'canceled'
                            ELSE o.payment_status
                        END,
                        cancelled_at = COALESCE(o.cancelled_at, NOW()),
                        updated_at = NOW()
                    FROM candidate_orders c
                    WHERE o.id = c.id
                      AND o.status = 'pending'
                    RETURNING o.id, o.stripe_payment_intent_id
                `);

                enqueueCancelledOrders(
                    cancelledAffectedRes.rows as Array<{ id: string; stripe_payment_intent_id?: string | null }>
                );
            }

            // 4. Secondary sweep (M4, R3 M1): cancel a bounded FIFO batch of stale orphan 'pending' orders (>20m old)
            //    with 0 active/sold reservations in ONE SQL round-trip aligned with idx_orders_pending_unpaid_created_at.
            const cancelledOrphansRes = await tx.execute(sql`
                WITH orphan_targets AS (
                    SELECT o.id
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
                    ORDER BY o.created_at ASC, o.id ASC
                    LIMIT ${SWEEP_BATCH_LIMIT}
                    FOR UPDATE OF o SKIP LOCKED
                )
                UPDATE orders o
                SET status = 'cancelled',
                    payment_status = 'canceled',
                    cancelled_at = COALESCE(o.cancelled_at, NOW()),
                    updated_at = NOW()
                FROM orphan_targets ot
                WHERE o.id = ot.id
                  AND o.status = 'pending'
                  AND o.payment_status IN ('unpaid', 'failed')
                RETURNING o.id, o.stripe_payment_intent_id
            `);

            enqueueCancelledOrders(
                cancelledOrphansRes.rows as Array<{ id: string; stripe_payment_intent_id?: string | null }>
            );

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

        let deletedCount = 0;
        for (let batch = 0; batch < PRUNE_MAX_BATCHES_PER_RUN; batch++) {
            const deleted = await db.execute(sql`
                DELETE FROM stripe_events
                WHERE ctid IN (
                    SELECT ctid
                    FROM stripe_events
                    WHERE created_at < NOW() - (${safeDays} * INTERVAL '1 day')
                    LIMIT ${PRUNE_BATCH_SIZE}
                )
            `);
            const batchDeleted = Number(deleted.rowCount || 0);
            deletedCount += batchDeleted;
            if (batchDeleted < PRUNE_BATCH_SIZE) {
                break;
            }
        }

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

export interface StaffAuditLogsPruneResult {
    skippedByLock: boolean;
    deletedCount: number;
}

/**
 * Prunes historical `staff_audit_logs` rows older than `retentionDays` (default 365 days,
 * configurable via STAFF_AUDIT_LOG_RETENTION_DAYS, minimum 30 days) using `idx_staff_audit_logs_created_at`
 * to prevent unbounded log table growth at scale (R2 L2).
 */
export async function pruneOldStaffAuditLogs(
    retentionDays: number = DEFAULT_AUDIT_LOGS_RETENTION_DAYS
): Promise<StaffAuditLogsPruneResult> {
    const safeDays = Math.max(30, Math.floor(retentionDays));
    let lockToken: string | null = null;

    try {
        const lockResult = await acquireRedisLock(
            AUDIT_LOGS_PRUNE_LOCK_KEY,
            AUDIT_LOGS_PRUNE_LOCK_TTL_SECONDS
        );
        if (!lockResult.acquired) {
            if (lockResult.reason === 'locked') {
                return { skippedByLock: true, deletedCount: 0 };
            }
            console.warn('[Sweeper] Redis lock unavailable for staff_audit_logs pruning, running idempotent DELETE:', {
                error: sanitizeErrorForLog(lockResult.error),
            });
        } else {
            lockToken = lockResult.token;
        }

        let deletedCount = 0;
        for (let batch = 0; batch < PRUNE_MAX_BATCHES_PER_RUN; batch++) {
            const deleted = await db.execute(sql`
                DELETE FROM staff_audit_logs
                WHERE ctid IN (
                    SELECT ctid
                    FROM staff_audit_logs
                    WHERE created_at < NOW() - (${safeDays} * INTERVAL '1 day')
                    LIMIT ${PRUNE_BATCH_SIZE}
                )
            `);
            const batchDeleted = Number(deleted.rowCount || 0);
            deletedCount += batchDeleted;
            if (batchDeleted < PRUNE_BATCH_SIZE) {
                break;
            }
        }

        if (deletedCount > 0) {
            console.log('[Sweeper] Pruned expired staff_audit_logs rows:', {
                deletedCount,
                retentionDays: safeDays,
            });
        }

        return { skippedByLock: false, deletedCount };
    } catch (error) {
        console.error('[Sweeper] Failed to prune old staff_audit_logs:', {
            error: sanitizeErrorForLog(error),
        });
        return { skippedByLock: false, deletedCount: 0 };
    } finally {
        if (lockToken) {
            await releaseRedisLock(AUDIT_LOGS_PRUNE_LOCK_KEY, lockToken);
        }
    }
}

let scheduledTasks: ScheduledTask[] = [];

/**
 * Stops all active sweeper/retention cron tasks cleanly during graceful shutdown (Final L2).
 */
export const stopInventorySweeper = (): void => {
    for (const task of scheduledTasks) {
        task.stop();
    }
    scheduledTasks = [];
};

// Run every minute to check for expired reservations, daily at 03:00 to prune >90-day stripe_events,
// and daily at 03:15 to prune >365-day staff_audit_logs.
export const startInventorySweeper = (): (() => void) => {
    if (scheduledTasks.length > 0) {
        stopInventorySweeper();
    }

    scheduledTasks = [
        cron.schedule('* * * * *', () => {
            sweepExpiredReservations().catch((err) =>
                console.error('[Sweeper] Unhandled error:', { error: sanitizeErrorForLog(err) })
            );
        }),
        cron.schedule('0 3 * * *', () => {
            pruneOldStripeEvents(DEFAULT_STRIPE_EVENTS_RETENTION_DAYS).catch((err) =>
                console.error('[Sweeper] Unhandled stripe_events prune error:', {
                    error: sanitizeErrorForLog(err),
                })
            );
        }),
        cron.schedule('15 3 * * *', () => {
            pruneOldStaffAuditLogs(DEFAULT_AUDIT_LOGS_RETENTION_DAYS).catch((err) =>
                console.error('[Sweeper] Unhandled staff_audit_logs prune error:', {
                    error: sanitizeErrorForLog(err),
                })
            );
        }),
    ];

    console.log('Inventory Sweeper, Stripe event pruning, and Staff Audit Log retention cron jobs initialized.');
    return stopInventorySweeper;
};

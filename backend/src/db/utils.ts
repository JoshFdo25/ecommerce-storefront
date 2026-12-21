import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { db, pool } from './index';
import * as schema from './schema';

const FATAL_CLIENT_PG_CODES = new Set(['57P01', '57P02', '57P03', '08000', '08003', '08006', '08P01']);
const FATAL_CLIENT_NODE_CODES = new Set(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNREFUSED']);

function shouldDestroyClientOnError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const err = error as { code?: string; message?: string };
    if (err.message === 'Query read timeout') return true;
    if (err.code && (FATAL_CLIENT_PG_CODES.has(err.code) || FATAL_CLIENT_NODE_CODES.has(err.code))) {
        return true;
    }
    return false;
}

/**
 * Checks out a single PostgreSQL client from the pool for the duration of `callback`,
 * wrapping it in a typed Drizzle instance (`connDb`) and releasing it immediately in `finally`.
 *
 * Use for multi-query read endpoints (such as `searchProducts`) so one HTTP request
 * occupies at most ONE pool connection instead of fanning out across N simultaneous slots.
 * IMPORTANT: Execute queries sequentially on `connDb` (never `Promise.all` on one client).
 */
export async function withSingleConnection<T>(
    callback: (connDb: NodePgDatabase<typeof schema>) => Promise<T>
): Promise<T> {
    const client = await pool.connect();
    let destroyClient = false;
    try {
        const connDb = drizzle(client, { schema });
        return await callback(connDb);
    } catch (error) {
        if (shouldDestroyClientOnError(error)) {
            destroyClient = true;
        }
        throw error;
    } finally {
        client.release(destroyClient);
    }
}

/**
 * Executes a transaction while dropping to the non-bypass `storefront_rls` role
 * and setting the PostgreSQL configuration for Customer RLS context.
 * `SET LOCAL ROLE` automatically reverts on commit/rollback (safe for connection pooling).
 *
 * @param customerId - The UUID of the authenticated customer
 * @param callback - The transaction callback to execute
 */
export async function withCustomerTransaction<T>(
    customerId: string,
    callback: (tx: any) => Promise<T>
): Promise<T> {
    return await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE storefront_rls`);
        await tx.execute(sql`
            SELECT set_config('request.jwt.claim.sub', ${customerId}, true),
                   set_config('request.jwt.claim.entity_type', 'customer', true),
                   set_config('statement_timeout', '15000', true),
                   set_config('lock_timeout', '8000', true),
                   set_config('idle_in_transaction_session_timeout', '30000', true)
        `);
        return await callback(tx);
    });
}

/**
 * Executes a transaction while dropping to the non-bypass `storefront_rls` role
 * and setting the PostgreSQL configuration for Staff RLS context.
 * `SET LOCAL ROLE` automatically reverts on commit/rollback (safe for connection pooling).
 *
 * @param staffId - The UUID of the authenticated staff member
 * @param callback - The transaction callback to execute
 */
export async function withStaffTransaction<T>(
    staffId: string,
    callback: (tx: any) => Promise<T>
): Promise<T> {
    return await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE storefront_rls`);
        await tx.execute(sql`
            SELECT set_config('request.jwt.claim.sub', ${staffId}, true),
                   set_config('request.jwt.claim.entity_type', 'staff', true),
                   set_config('statement_timeout', '15000', true),
                   set_config('lock_timeout', '8000', true),
                   set_config('idle_in_transaction_session_timeout', '30000', true)
        `);
        return await callback(tx);
    });
}

/**
 * Executes a guest checkout transaction under the non-bypass `storefront_rls` role
 * scoped strictly to a single pre-generated `orderId` (M7). The transaction cannot read
 * or modify any other guest's orders, customer profiles, or staff records.
 */
export async function withGuestCheckoutTransaction<T>(
    orderId: string,
    callback: (tx: any) => Promise<T>
): Promise<T> {
    return await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL ROLE storefront_rls`);
        await tx.execute(sql`
            SELECT set_config('request.jwt.claim.entity_type', 'guest_checkout', true),
                   set_config('request.guest_checkout_order_id', ${orderId}, true),
                   set_config('statement_timeout', '15000', true),
                   set_config('lock_timeout', '8000', true),
                   set_config('idle_in_transaction_session_timeout', '30000', true)
        `);
        return await callback(tx);
    });
}

/**
 * Aggregates positive product stock quantities from reservation rows into a `productId -> qty` map.
 */
export function aggregateStockByProduct(
    rows: Array<{ product_id?: string | null; quantity?: number | string | null }>
): Map<string, number> {
    const restoreByProduct = new Map<string, number>();
    for (const row of rows) {
        if (!row.product_id) continue;
        const qty = Number(row.quantity);
        if (Number.isFinite(qty) && qty > 0) {
            restoreByProduct.set(row.product_id, (restoreByProduct.get(row.product_id) || 0) + Math.floor(qty));
        }
    }
    return restoreByProduct;
}

/**
 * Restores stock for multiple products in ONE set-based SQL round-trip while locking
 * rows in deterministic `p.id ASC FOR UPDATE` order (matching `reserve_products_stock_batch`
 * to prevent PostgreSQL deadlocks `40P01`) (R2 L1).
 * Returns the total number of units restored.
 */
export async function restoreProductStockBatch(
    tx: { execute: (query: any) => Promise<any> },
    restoreByProduct: Map<string, number>
): Promise<number> {
    const entries = Array.from(restoreByProduct.entries())
        .filter(([productId, qty]) => Boolean(productId) && Number.isFinite(qty) && qty > 0)
        .sort(([a], [b]) => a.localeCompare(b));

    if (entries.length === 0) return 0;

    const valuesSql = sql.join(
        entries.map(([productId, qty]) => sql`(${productId}::uuid, ${Math.floor(qty)}::integer)`),
        sql`, `
    );

    await tx.execute(sql`
        WITH deltas(product_id, qty) AS (
            VALUES ${valuesSql}
        ),
        locked AS (
            SELECT p.id, d.qty
            FROM public.products p
            JOIN deltas d ON d.product_id = p.id
            ORDER BY p.id ASC
            FOR UPDATE
        )
        UPDATE public.products p
        SET stock_quantity = p.stock_quantity + l.qty
        FROM locked l
        WHERE p.id = l.id
    `);

    return entries.reduce((sum, [, qty]) => sum + Math.floor(qty), 0);
}

/**
 * Legacy compatibility alias for withCustomerTransaction
 */
export const withUserTransaction = withCustomerTransaction;

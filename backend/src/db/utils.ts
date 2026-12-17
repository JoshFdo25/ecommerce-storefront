import { sql } from 'drizzle-orm';
import { db } from './index';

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
                   set_config('request.jwt.claim.entity_type', 'customer', true)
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
                   set_config('request.jwt.claim.entity_type', 'staff', true)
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
                   set_config('request.guest_checkout_order_id', ${orderId}, true)
        `);
        return await callback(tx);
    });
}

/**
 * Legacy compatibility alias for withCustomerTransaction
 */
export const withUserTransaction = withCustomerTransaction;

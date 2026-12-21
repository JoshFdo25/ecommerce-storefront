import { sql } from 'drizzle-orm';
import { redisClient } from './redis';
import { withCustomerTransaction } from '../db/utils';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUEST_SESSION_REGEX = /^[0-9a-f]{64}$/i;

/**
 * Atomically migrates items from a Redis guest cart to the customer's PostgreSQL cart
 * in a single set-based SQL statement (M1), clamping each product's quantity to its
 * available stock and `max_per_order`.
 *
 * Pre-validates product UUIDs outside PostgreSQL so malformed Redis keys can never
 * trigger `22P02` and abort the surrounding transaction (`25P02`).
 * Deletes the guest cart key in Redis only after the transaction commits.
 */
export async function migrateGuestCartToCustomer(customerId: string, guestSessionId?: string | null): Promise<void> {
    if (!customerId || !guestSessionId) return;

    // Validate that it's a valid 64-hex string to prevent arbitrary key queries
    if (typeof guestSessionId !== 'string' || !GUEST_SESSION_REGEX.test(guestSessionId)) {
        return;
    }

    const redisKey = `guest_cart:${guestSessionId}`;
    const guestCart = await redisClient.hgetall(redisKey);

    if (!guestCart || Object.keys(guestCart).length === 0) {
        return;
    }

    // Filter strictly to valid UUIDs & positive integer quantities BEFORE touching PostgreSQL
    const validItems: Array<{ productId: string; quantity: number }> = [];
    for (const [rawProductId, dataStr] of Object.entries(guestCart)) {
        const productId = rawProductId.trim();
        if (!UUID_REGEX.test(productId)) {
            continue;
        }
        try {
            const data = JSON.parse(dataStr);
            const rawQty = Number(data?.quantity);
            const quantity = Number.isFinite(rawQty) ? Math.floor(rawQty) : 1;
            if (quantity > 0) {
                validItems.push({ productId, quantity: Math.min(quantity, 10_000) });
            }
        } catch {
            // Skip malformed JSON entry without aborting valid cart items
        }
    }

    if (validItems.length === 0) {
        await redisClient.del(redisKey);
        return;
    }

    // Deterministic ordering prevents row-lock contention on concurrent logins
    validItems.sort((a, b) => a.productId.localeCompare(b.productId));

    const incomingValues = sql.join(
        validItems.map((item) => sql`(${item.productId}::uuid, ${item.quantity}::integer)`),
        sql`, `
    );

    await withCustomerTransaction(customerId, async (tx) => {
        await tx.execute(sql`
            WITH incoming(product_id, req_qty) AS (
                VALUES ${incomingValues}
            ),
            validated AS (
                SELECT
                    p.id AS product_id,
                    i.req_qty,
                    CASE
                        WHEN p.max_per_order IS NOT NULL THEN LEAST(p.stock_quantity, p.max_per_order)
                        ELSE p.stock_quantity
                    END AS max_limit
                FROM incoming i
                JOIN public.products p
                  ON p.id = i.product_id
                 AND p.is_active = true
                WHERE (
                    CASE
                        WHEN p.max_per_order IS NOT NULL THEN LEAST(p.stock_quantity, p.max_per_order)
                        ELSE p.stock_quantity
                    END
                ) > 0
            ),
            updated AS (
                UPDATE public.cart_items ci
                SET quantity = LEAST(ci.quantity + v.req_qty, v.max_limit)
                FROM validated v
                WHERE ci.customer_id = ${customerId}::uuid
                  AND ci.product_id = v.product_id
                RETURNING ci.product_id
            )
            INSERT INTO public.cart_items (customer_id, product_id, quantity)
            SELECT ${customerId}::uuid, v.product_id, LEAST(v.req_qty, v.max_limit)
            FROM validated v
            WHERE NOT EXISTS (
                SELECT 1 FROM updated u WHERE u.product_id = v.product_id
            )
            ON CONFLICT (customer_id, product_id)
            DO UPDATE SET quantity = LEAST(
                public.cart_items.quantity + EXCLUDED.quantity,
                (
                    SELECT CASE
                        WHEN p.max_per_order IS NOT NULL THEN LEAST(p.stock_quantity, p.max_per_order)
                        ELSE p.stock_quantity
                    END
                    FROM public.products p
                    WHERE p.id = EXCLUDED.product_id
                )
            )
        `);
    });

    await redisClient.del(redisKey);
}

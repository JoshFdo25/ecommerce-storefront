import { db } from '../db';
import { cartItems, products } from '../db/schema';
import { sql } from 'drizzle-orm';
import { redisClient } from './redis';
import { withCustomerTransaction } from '../db/utils';

/**
 * Atomically migrates items from a Redis guest cart to the customer's PostgreSQL cart.
 * Clamps quantity to available stock and max_per_order.
 * Deletes the guest cart key in Redis once successfully migrated.
 */
export async function migrateGuestCartToCustomer(customerId: string, guestSessionId?: string | null): Promise<void> {
    if (!customerId || !guestSessionId) return;

    // Validate that it's a valid 64-hex string to prevent arbitrary key queries
    if (typeof guestSessionId !== 'string' || !/^[0-9a-f]{64}$/i.test(guestSessionId)) {
        return;
    }

    const redisKey = `guest_cart:${guestSessionId}`;
    const guestCart = await redisClient.hgetall(redisKey);

    if (!guestCart || Object.keys(guestCart).length === 0) {
        return;
    }

    await withCustomerTransaction(customerId, async (tx) => {
        for (const [productId, dataStr] of Object.entries(guestCart)) {
            try {
                const data = JSON.parse(dataStr);
                const quantity = typeof data.quantity === 'number' ? data.quantity : 1;
                if (quantity <= 0) continue;

                // Validate active product exists and read current stock limit
                const productResult = await tx.execute(sql`
                    SELECT stock_quantity, max_per_order 
                    FROM products 
                    WHERE id = ${productId} AND is_active = true
                `);
                const product = productResult.rows[0];
                if (!product) continue;

                const stock = product.stock_quantity || 0;
                const maxPerOrder = product.max_per_order;
                const limit = maxPerOrder != null ? Math.min(stock, maxPerOrder) : stock;

                if (limit > 0) {
                    await tx.execute(sql`
                        INSERT INTO cart_items (customer_id, product_id, quantity)
                        VALUES (${customerId}, ${productId}, LEAST(${quantity}::int, ${limit}::int))
                        ON CONFLICT (customer_id, product_id)
                        DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, ${limit}::int)
                    `);
                }
            } catch (err) {
                console.error(`Error migrating item ${productId} for customer ${customerId}:`, err);
            }
        }
    });

    await redisClient.del(redisKey);
}

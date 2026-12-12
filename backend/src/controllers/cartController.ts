import { Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';
import { cartItems, products } from '../db/schema';
import { eq, sql, inArray } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { withCustomerTransaction } from '../db/utils';
import { migrateGuestCartToCustomer } from '../lib/cart';

// Helper to validate or generate Guest Session ID
const getOrGenerateGuestSessionId = (req: Request): string => {
    let guestSessionId = req.body.guestSessionId || req.query.guestSessionId;
    
    // Validate that it's a 32-character hex string (generated from crypto.randomBytes)
    const isValidFormat = typeof guestSessionId === 'string' && /^[0-9a-f]{64}$/i.test(guestSessionId);
    
    if (!guestSessionId || !isValidFormat) {
        guestSessionId = crypto.randomBytes(32).toString('hex');
    }
    return guestSessionId;
};

export const addItem = async (req: Request, res: Response) => {
    try {
        const { item, guestSessionId } = req.body; // { productId, quantity }
        const customerId = req.customer?.id || req.user?.id;

        if (customerId) {
            // If user has any items in guest cart, seamlessly merge them first
            if (guestSessionId) {
                await migrateGuestCartToCustomer(customerId, guestSessionId);
            }

            // AUTHENTICATED CUSTOMER CART (PostgreSQL via Drizzle under enforced RLS)
            await withCustomerTransaction(customerId, async (tx) => {
                const productRes = await tx.execute(sql`SELECT stock_quantity, max_per_order FROM products WHERE id = ${item.productId} AND is_active = true`);
                const stock = productRes.rows[0]?.stock_quantity || 0;
                const maxPerOrder = productRes.rows[0]?.max_per_order;
                const limit = maxPerOrder != null ? Math.min(stock, maxPerOrder) : stock;

                if (limit < item.quantity) {
                    throw new Error(stock < item.quantity ? 'Insufficient stock' : 'Exceeds maximum quantity per order');
                }

                await tx.execute(sql`
                    INSERT INTO cart_items (customer_id, product_id, quantity)
                    VALUES (${customerId}, ${item.productId}, ${item.quantity})
                    ON CONFLICT (customer_id, product_id)
                    DO UPDATE SET quantity = LEAST(cart_items.quantity + EXCLUDED.quantity, ${limit}::int)
                `);
            });
            return res.json({ success: true });
        } else {
            // GUEST CART (Redis)
            const resolvedGuestSessionId = getOrGenerateGuestSessionId(req);
            const redisKey = `guest_cart:${resolvedGuestSessionId}`;

            // Check stock directly from DB (no user context needed for simple SELECT)
            const [product] = await db.select({ stock: products.stockQuantity, maxPerOrder: products.maxPerOrder }).from(products).where(eq(products.id, item.productId)).limit(1);
            
            if (!product) {
                return res.status(404).json({ error: 'Product not found' });
            }

            const stock = product.stock || 0;
            const limit = product.maxPerOrder != null ? Math.min(stock, product.maxPerOrder) : stock;

            if (limit < item.quantity) {
                return res.status(400).json({ error: stock < item.quantity ? 'Insufficient stock' : 'Exceeds maximum quantity per order' });
            }

            // Get existing item in Redis to increment
            const existingRaw = await redisClient.hget(redisKey, item.productId);
            const existingQty = existingRaw ? JSON.parse(existingRaw).quantity : 0;
            const newQty = Math.min(existingQty + item.quantity, limit);

            await redisClient.hset(redisKey, item.productId, JSON.stringify({ quantity: newQty }));
            await redisClient.expire(redisKey, 7 * 24 * 60 * 60); // 7 days TTL

            return res.json({ guestSessionId: resolvedGuestSessionId, success: true });
        }
    } catch (error: any) {
        if (error.message === 'Insufficient stock') {
            return res.status(400).json({ error: 'Insufficient stock' });
        }
        console.error('Cart Add Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getCart = async (req: Request, res: Response) => {
    try {
        const customerId = req.customer?.id || req.user?.id;
        const guestSessionId = (req.query.guestSessionId || req.body?.guestSessionId) as string;

        if (customerId) {
            // If user has any items in guest cart, seamlessly merge them first
            if (guestSessionId) {
                await migrateGuestCartToCustomer(customerId, guestSessionId);
            }

            // AUTHENTICATED CUSTOMER CART
            // Using withCustomerTransaction ensures RLS policies apply!
            const items = await withCustomerTransaction(customerId, async (tx) => {
                const result = await tx.execute(sql`
                    SELECT ci.quantity, p.id as product_id, p.name, p.price, p.stock_quantity, p.max_per_order, p.images
                    FROM cart_items ci
                    JOIN products p ON ci.product_id = p.id
                    WHERE ci.customer_id = ${customerId}
                `);
                return result.rows;
            });
            return res.json(items);
        } else {
            // GUEST CART
            if (!guestSessionId) return res.json([]);

            const redisKey = `guest_cart:${guestSessionId}`;
            const rawItems = await redisClient.hgetall(redisKey);
            
            if (Object.keys(rawItems).length === 0) return res.json([]);

            // Fetch product details for the guest cart
            const productIds = Object.keys(rawItems);
            const productDetails = await db.select({
                id: products.id,
                name: products.name,
                price: products.price,
                stock: products.stockQuantity,
                maxPerOrder: products.maxPerOrder,
                images: products.images
            }).from(products).where(inArray(products.id, productIds));

            const enrichedCart = productDetails.map(p => ({
                product_id: p.id,
                name: p.name,
                price: p.price,
                stock_quantity: p.stock,
                max_per_order: p.maxPerOrder,
                images: p.images,
                quantity: JSON.parse(rawItems[p.id]).quantity
            }));

            return res.json(enrichedCart);
        }
    } catch (error) {
        console.error('Get Cart Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateItem = async (req: Request, res: Response) => {
    try {
        const { item } = req.body; // { productId, quantity }
        const customerId = req.customer?.id || req.user?.id;

        if (customerId) {
            let finalQty = 0;
            await withCustomerTransaction(customerId, async (tx) => {
                const productRes = await tx.execute(sql`SELECT stock_quantity FROM products WHERE id = ${item.productId} AND is_active = true`);
                const stock = productRes.rows[0]?.stock_quantity || 0;

                if (item.quantity <= 0) {
                    await tx.execute(sql`DELETE FROM cart_items WHERE customer_id = ${customerId} AND product_id = ${item.productId}`);
                } else {
                    finalQty = Math.min(item.quantity, stock);
                    await tx.execute(sql`
                        UPDATE cart_items SET quantity = ${finalQty}
                        WHERE customer_id = ${customerId} AND product_id = ${item.productId}
                    `);
                }
            });
            return res.json({ success: true, updatedItem: { product_id: item.productId, quantity: finalQty } });
        } else {
            const guestSessionId = getOrGenerateGuestSessionId(req);
            const redisKey = `guest_cart:${guestSessionId}`;
            let finalQty = 0;

            if (item.quantity <= 0) {
                await redisClient.hdel(redisKey, item.productId);
            } else {
                const [product] = await db.select({ stock: products.stockQuantity }).from(products).where(eq(products.id, item.productId)).limit(1);
                finalQty = Math.min(item.quantity, product?.stock || 0);
                await redisClient.hset(redisKey, item.productId, JSON.stringify({ quantity: finalQty }));
                await redisClient.expire(redisKey, 7 * 24 * 60 * 60);
            }
            return res.json({ guestSessionId, success: true, updatedItem: { product_id: item.productId, quantity: finalQty } });
        }
    } catch (error) {
        console.error('Cart Update Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const removeItem = async (req: Request, res: Response) => {
    try {
        const { productId } = req.params;
        const customerId = req.customer?.id || req.user?.id;

        if (customerId) {
            await withCustomerTransaction(customerId, async (tx) => {
                await tx.execute(sql`DELETE FROM cart_items WHERE customer_id = ${customerId} AND product_id = ${productId}`);
            });
            return res.json({ success: true });
        } else {
            const guestSessionId = req.query.guestSessionId as string || req.body.guestSessionId;
            if (guestSessionId) {
                const redisKey = `guest_cart:${guestSessionId}`;
                await redisClient.hdel(redisKey, productId);
            }
            return res.json({ success: true });
        }
    } catch (error) {
        console.error('Cart Remove Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const clearCart = async (req: Request, res: Response) => {
    try {
        const customerId = req.customer?.id || req.user?.id;

        if (customerId) {
            await withCustomerTransaction(customerId, async (tx) => {
                await tx.execute(sql`DELETE FROM cart_items WHERE customer_id = ${customerId}`);
            });
            return res.json({ success: true });
        } else {
            const guestSessionId = req.query.guestSessionId as string || req.body.guestSessionId;
            if (guestSessionId) {
                const redisKey = `guest_cart:${guestSessionId}`;
                await redisClient.del(redisKey);
            }
            return res.json({ success: true });
        }
    } catch (error) {
        console.error('Cart Clear Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

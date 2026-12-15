import { Request, Response } from 'express';
import Stripe from 'stripe';
import { db } from '../db';
import { products, cartItems, orders, orderItems, inventoryReservations, customerProfiles } from '../db/schema';
import { eq, inArray, sql } from 'drizzle-orm';
import { withCustomerTransaction } from '../db/utils';
import { redisClient } from '../lib/redis';
import { migrateGuestCartToCustomer } from '../lib/cart';
import crypto from 'crypto';

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2025-02-24.acacia' });

export const createCheckoutSession = async (req: Request, res: Response) => {
    try {
        const { guestSessionId, shippingAddress } = req.body;
        let cartToProcess: Array<{ productId: string, quantity: number }> = [];
        let customerId = req.customer?.id || req.user?.id;

        // 1. Resolve Cart
        if (customerId) {
            if (guestSessionId) {
                await migrateGuestCartToCustomer(customerId, guestSessionId);
            }
            const items = await withCustomerTransaction(customerId, async (tx) => {
                return await tx.select().from(cartItems).where(eq(cartItems.customerId, customerId));
            });
            cartToProcess = items.map((i: any) => ({ productId: i.productId, quantity: i.quantity }));
        } else if (guestSessionId) {
            const rawItems = await redisClient.hgetall(`guest_cart:${guestSessionId}`);
            cartToProcess = Object.entries(rawItems).map(([productId, dataStr]) => ({
                productId,
                quantity: JSON.parse(dataStr).quantity
            }));
        }

        if (cartToProcess.length === 0) {
            return res.status(400).json({ error: 'Cart is empty' });
        }

        // 2. Lock Inventory and Calculate Price Server-Side
        let totalAmount = 0;
        const processedItems: Array<{ product: any, quantity: number }> = [];

        const txWrapper = customerId ? (cb: any) => withCustomerTransaction(customerId, cb) : db.transaction.bind(db);

        const checkoutData = await txWrapper(async (tx: any) => {
            for (const item of cartToProcess) {
                // Atomically lock product row, verify stock, and decrement via SECURITY DEFINER helper
                // (preserves strict NOBYPASSRLS isolation so customer transactions cannot arbitrarily UPDATE products)
                const productRes = await tx.execute(sql`
                    SELECT id, name, price, stock_quantity
                    FROM public.reserve_product_stock(${item.productId}::uuid, ${item.quantity}::integer)
                `);

                const product = productRes.rows[0];
                if (!product) {
                    throw new Error(`Item ${item.productId} is out of stock`);
                }

                const unitPrice = Number(product.price);
                totalAmount += (unitPrice * item.quantity);
                processedItems.push({ product: { ...product, price: unitPrice }, quantity: item.quantity });

                // Create Inventory Reservation (holds stock for 15 minutes)
                await tx.execute(sql`
                    INSERT INTO inventory_reservations (customer_id, product_id, quantity, status, expires_at)
                    VALUES (${customerId || null}, ${item.productId}, ${item.quantity}, 'reserved', NOW() + INTERVAL '15 minutes')
                `);
            }

            // Create Pending Order
            const orderRes = await tx.execute(sql`
                INSERT INTO orders (customer_id, total_amount, shipping_address, status)
                VALUES (${customerId || null}, ${totalAmount}, ${JSON.stringify(shippingAddress)}::jsonb, 'pending')
                RETURNING id
            `);
            const order = orderRes.rows[0];

            for (const pItem of processedItems) {
                await tx.execute(sql`
                    INSERT INTO order_items (order_id, product_id, product_name_at_purchase, quantity, price_at_purchase)
                    VALUES (${order.id}, ${pItem.product.id}, ${pItem.product.name}, ${pItem.quantity}, ${pItem.product.price})
                `);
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

                // Check for duplicate address to avoid redundancy
                const isDuplicate = currentAddresses.some((addr: any) =>
                    addr.addressLine1?.trim().toLowerCase() === shippingAddress.addressLine1?.trim().toLowerCase() &&
                    addr.city?.trim().toLowerCase() === shippingAddress.city?.trim().toLowerCase() &&
                    addr.state?.trim().toLowerCase() === shippingAddress.state?.trim().toLowerCase() &&
                    addr.postalCode?.trim().toLowerCase() === shippingAddress.postalCode?.trim().toLowerCase() &&
                    addr.firstName?.trim().toLowerCase() === shippingAddress.firstName?.trim().toLowerCase() &&
                    addr.lastName?.trim().toLowerCase() === shippingAddress.lastName?.trim().toLowerCase()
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
                        isDefault: isFirst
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

            return order;
        });

        // 3. Create Stripe Payment Intent
        const paymentIntent = await stripe.paymentIntents.create({
            amount: totalAmount,
            currency: 'usd',
            metadata: {
                orderId: checkoutData.id,
                customerId: customerId || 'guest',
                userId: customerId || 'guest'
            }
        });

        // Link payment intent to order
        await db.execute(sql`UPDATE orders SET stripe_payment_intent_id = ${paymentIntent.id} WHERE id = ${checkoutData.id}`);

        return res.json({ clientSecret: paymentIntent.client_secret, orderId: checkoutData.id });

    } catch (error: any) {
        console.error('Checkout Error:', error);
        return res.status(400).json({ error: error.message || 'Internal Server Error' });
    }
};

export const stripeWebhook = async (req: Request, res: Response) => {
    const sig = req.headers['stripe-signature'];

    let event: Stripe.Event;
    try {
        event = stripe.webhooks.constructEvent(req.body, sig!, process.env.STRIPE_WEBHOOK_SECRET!);
    } catch (err: any) {
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    try {
        const existingEvent = await db.execute(sql`SELECT id FROM stripe_events WHERE id = ${event.id}`);
        if (existingEvent.rows.length > 0) {
            return res.status(200).json({ received: true });
        }

        await db.execute(sql`INSERT INTO stripe_events (id, type, status) VALUES (${event.id}, ${event.type}, 'processing')`);

        if (event.type === 'payment_intent.succeeded') {
            const paymentIntent = event.data.object as Stripe.PaymentIntent;
            const orderId = paymentIntent.metadata.orderId;
            const shopperId = paymentIntent.metadata.customerId || paymentIntent.metadata.userId;

            // Fulfill the order
            await db.transaction(async (tx) => {
                await tx.execute(sql`UPDATE orders SET status = 'processing' WHERE id = ${orderId}`);

                const items = await tx.execute(sql`SELECT product_id, quantity FROM order_items WHERE order_id = ${orderId}`);
                for (const item of items.rows) {
                    if (shopperId === 'guest') {
                        await tx.execute(sql`
                            UPDATE inventory_reservations 
                            SET status = 'sold' 
                            WHERE product_id = ${item.product_id} AND status = 'reserved' 
                            AND customer_id IS NULL
                        `);
                    } else {
                        await tx.execute(sql`
                            UPDATE inventory_reservations 
                            SET status = 'sold' 
                            WHERE product_id = ${item.product_id} AND status = 'reserved' 
                            AND customer_id = ${shopperId}
                        `);
                    }
                }
            });
            console.log(`✅ Successfully processed webhook for Order: ${orderId}`);
        }

        await db.execute(sql`UPDATE stripe_events SET status = 'processed' WHERE id = ${event.id}`);
        return res.status(200).json({ received: true });

    } catch (err) {
        console.error('Webhook processing failed:', err);
        return res.status(500).end();
    }
};

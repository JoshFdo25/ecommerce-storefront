import { Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';
import { users, orders } from '../db/schema';
import { eq, and, sql, desc } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { sendEmail } from '../lib/email';

export const getAnalytics = async (req: Request, res: Response) => {
    try {
        const result = await db.execute(sql`
            SELECT 
                COUNT(id) as total_orders, 
                SUM(total_amount) as total_revenue
            FROM orders
            WHERE status != 'cancelled'
        `);
        
        const analytics = result.rows[0];
        
        return res.json({
            totalOrders: Number(analytics?.total_orders || 0),
            totalRevenue: Number(analytics?.total_revenue || 0)
        });
    } catch (error) {
        console.error('Analytics Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getOrders = async (req: Request, res: Response) => {
    try {
        const allOrders = await db.query.orders.findMany({
            with: {
                user: {
                    columns: { email: true }
                }
            },
            orderBy: [desc(orders.createdAt)]
        });
        return res.json(allOrders);
    } catch (error) {
        console.error('Get Orders Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateOrderStatus = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const { status } = req.body;

        if (!['pending', 'processing', 'shipped', 'delivered', 'cancelled'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status' });
        }

        const [updatedOrder] = await db.update(orders)
            .set({ status })
            .where(eq(orders.id, id))
            .returning();

        if (!updatedOrder) {
            return res.status(404).json({ error: 'Order not found' });
        }

        return res.json(updatedOrder);
    } catch (error) {
        console.error('Update Order Status Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getCustomers = async (req: Request, res: Response) => {
    try {
        const customers = await db.query.users.findMany({
            where: and(
                eq(users.role, 'customer'),
                eq(users.isDeleted, false)
            ),
            with: {
                profile: true
            },
            orderBy: [desc(users.createdAt)]
        });
        return res.json(customers);
    } catch (error) {
        console.error('Get Customers Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteCustomer = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        const [deletedUser] = await db.update(users)
            .set({ isDeleted: true })
            .where(eq(users.id, id))
            .returning();

        if (!deletedUser) {
            return res.status(404).json({ error: 'Customer not found' });
        }

        return res.json({ message: 'Customer account deleted successfully' });
    } catch (error) {
        console.error('Delete Customer Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const createInvite = async (req: Request, res: Response) => {
    try {
        const { email, role } = req.body;

        if (!['manager', 'admin'].includes(role)) {
            return res.status(400).json({ error: 'Role must be manager or admin' });
        }

        // Check if user already exists
        const existingUser = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingUser.length > 0) {
            return res.status(409).json({ error: 'A user with this email already exists' });
        }

        // Generate token
        const token = crypto.randomBytes(32).toString('hex');
        const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

        // Store in Redis (48 hours)
        await redisClient.set(`invite_token:${hashedToken}`, JSON.stringify({ email, role }), 'EX', 172800);

        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3000';
        const inviteLink = `${frontendUrl}/invite/${token}`;

        await sendEmail({
            to: email,
            subject: 'You have been invited to Acme Store Staff',
            html: `<p>You have been invited to join Acme Store as a ${role}.</p>
                   <p>Click <a href="${inviteLink}">here</a> to create your account and set your password.</p>
                   <p>This link expires in 48 hours.</p>`
        });

        return res.status(200).json({ message: 'Invite sent successfully' });
    } catch (error) {
        console.error('Create Invite Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

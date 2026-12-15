import { Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';
import { customers, staffUsers, orders, staffAuditLogs } from '../db/schema';
import { eq, sql, desc, and } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { sendEmail, EmailDeliveryError } from '../lib/email';
import { revokeAllCustomerSessions, revokeAllStaffSessions } from '../lib/sessions';
import { recordStaffAuditLog } from '../lib/audit';
import { withStaffTransaction } from '../db/utils';

export const getAnalytics = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const result = await withStaffTransaction(staffId, async (tx) => {
            return await tx.execute(sql`
                SELECT 
                    COUNT(id) as total_orders, 
                    SUM(total_amount) as total_revenue
                FROM orders
                WHERE status != 'cancelled'
            `);
        });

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
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const allOrders = await withStaffTransaction(staffId, async (tx) => {
            return await tx.query.orders.findMany({
                with: {
                    customer: {
                        columns: { email: true }
                    }
                },
                orderBy: [desc(orders.createdAt)]
            });
        });

        // Provide user object for backwards compatibility with admin frontend
        const formattedOrders = allOrders.map((order: any) => ({
            ...order,
            user: order.customer ? { email: order.customer.email } : null
        }));

        return res.json(formattedOrders);
    } catch (error) {
        console.error('Get Orders Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateOrderStatus = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id);
        const { status } = req.body;

        if (!['pending', 'processing', 'shipped', 'delivered', 'cancelled'].includes(status)) {
            return res.status(400).json({ error: 'Invalid status' });
        }

        const [updatedOrder] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.update(orders)
                .set({ status })
                .where(eq(orders.id, id))
                .returning();
        });

        if (!updatedOrder) {
            return res.status(404).json({ error: 'Order not found' });
        }

        await recordStaffAuditLog(req, {
            action: 'order.status.updated',
            targetType: 'order',
            targetId: updatedOrder.id,
            metadata: { status },
        });

        return res.json(updatedOrder);
    } catch (error) {
        console.error('Update Order Status Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getCustomers = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const customerList = await withStaffTransaction(staffId, async (tx) => {
            return await tx.query.customers.findMany({
                where: eq(customers.isDeleted, false),
                columns: {
                    passwordHash: false,
                },
                with: {
                    profile: true
                },
                orderBy: [desc(customers.createdAt)]
            });
        });
        return res.json(customerList);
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

        const id = String(req.params.id);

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
                .orderBy(desc(staffUsers.createdAt));
        });

        return res.json(members);
    } catch (error) {
        console.error('Get Members Error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateMember = async (req: Request, res: Response) => {
    try {
        const id = String(req.params.id);
        const currentAdminId = req.staff?.id;
        if (!currentAdminId) {
            return res.status(401).json({ error: 'Staff authentication required' });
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
        const id = String(req.params.id);
        const currentAdminId = req.staff?.id;
        if (!currentAdminId) {
            return res.status(401).json({ error: 'Staff authentication required' });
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
        const id = String(req.params.id);
        const currentAdminId = req.staff?.id;
        if (!currentAdminId) {
            return res.status(401).json({ error: 'Staff authentication required' });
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

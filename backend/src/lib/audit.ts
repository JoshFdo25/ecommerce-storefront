import type { Request } from 'express';
import { db } from '../db';
import { staffAuditLogs } from '../db/schema';

export type StaffAuditAction =
    | 'staff.login.success'
    | 'staff.login.failed'
    | 'staff.logout'
    | 'staff.password.reset'
    | 'staff.token.reuse_detected'
    | 'staff.mfa.enabled'
    | 'staff.mfa.disabled'
    | 'staff.mfa.reset_by_admin'
    | 'staff.invite.created'
    | 'staff.invite.accepted'
    | 'staff.member.updated'
    | 'staff.member.deactivated'
    | 'customer.banned'
    | 'order.status.updated'
    | 'order.cancelled'
    | 'order.refunded';

export interface StaffAuditEntry {
    actorStaffId?: string | null;
    actorEmail?: string | null;
    action: StaffAuditAction;
    targetType?: 'staff' | 'customer' | 'order' | 'invite' | 'session';
    targetId?: string | null;
    metadata?: Record<string, unknown>;
}

/**
 * Records an immutable administrative or staff-authentication audit event in `staff_audit_logs`.
 * Failures are logged and never re-thrown so transient logging errors do not break API responses.
 */
export async function recordStaffAuditLog(
    req: Request,
    entry: StaffAuditEntry
): Promise<void> {
    try {
        const ipAddress = req.ip ? req.ip.slice(0, 64) : null;
        const userAgent = req.get('user-agent')?.slice(0, 512) || null;

        await db.insert(staffAuditLogs).values({
            actorStaffId: entry.actorStaffId ?? req.staff?.id ?? null,
            actorEmail: entry.actorEmail ?? req.staff?.email ?? null,
            action: entry.action,
            targetType: entry.targetType ?? null,
            targetId: entry.targetId ?? null,
            ipAddress,
            userAgent,
            metadata: entry.metadata ?? {},
        });
    } catch (error) {
        console.error(`[AuditLog] Failed to persist ${entry.action}:`, error);
    }
}

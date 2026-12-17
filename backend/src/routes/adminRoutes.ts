import { Router } from 'express';
import { requireStaffAuth, requireStaffPermission } from '../middleware/staffAuth';
import { validateRequest } from '../middleware/validate';
import { CreateInviteSchema, UpdateMemberSchema } from '../schemas';
import staffAuthRoutes from './staffAuthRoutes';
import { 
    getAnalytics, 
    getOrders, 
    updateOrderStatus, 
    refundOrder,
    getCustomers, 
    deleteCustomer, 
    createInvite,
    getMembers,
    updateMember,
    deleteMember,
    resetMemberMfa,
    getAuditLogs
} from '../controllers/adminController';

const router = Router();

// Staff Authentication sub-router (/api/v1/admin/auth/*)
router.use('/auth', staffAuthRoutes);

// Analytics
router.get('/analytics', requireStaffPermission('analytics:read'), getAnalytics);

// Orders
router.get('/orders', requireStaffPermission('orders:read'), getOrders);
router.put('/orders/:id/status', requireStaffPermission('orders:write'), updateOrderStatus);
router.post('/orders/:id/refund', requireStaffPermission('orders:write'), refundOrder);

// Customers
router.get('/customers', requireStaffPermission('customers:read'), getCustomers);
router.delete('/customers/:id', requireStaffAuth(['admin']), deleteCustomer);

// Staff Provisioning & Team Management (Admin only)
router.post('/invites', requireStaffAuth(['admin']), validateRequest(CreateInviteSchema), createInvite);
router.get('/members', requireStaffAuth(['admin']), getMembers);
router.put('/members/:id', requireStaffAuth(['admin']), validateRequest(UpdateMemberSchema), updateMember);
router.delete('/members/:id/mfa', requireStaffAuth(['admin']), resetMemberMfa);
router.delete('/members/:id', requireStaffAuth(['admin']), deleteMember);

// Administrative Audit Trail (Admin only)
router.get('/audit-logs', requireStaffAuth(['admin']), getAuditLogs);

export default router;

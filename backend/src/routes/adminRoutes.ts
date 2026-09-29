import { Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { 
    getAnalytics, 
    getOrders, 
    updateOrderStatus, 
    getCustomers, 
    deleteCustomer, 
    createInvite 
} from '../controllers/adminController';

const router = Router();

// Analytics
router.get('/analytics', requireAuth(['admin', 'manager']), getAnalytics);

// Orders
router.get('/orders', requireAuth(['admin', 'manager']), getOrders);
router.put('/orders/:id/status', requireAuth(['admin', 'manager']), updateOrderStatus);

// Customers (Admin only)
router.get('/customers', requireAuth(['admin']), getCustomers);
router.delete('/customers/:id', requireAuth(['admin']), deleteCustomer);

// Staff Provisioning (Admin only)
router.post('/invites', requireAuth(['admin']), createInvite);

export default router;

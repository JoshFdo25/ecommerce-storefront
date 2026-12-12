export { requireCustomerAuth, optionalCustomerAuth } from './customerAuth';
export { requireStaffAuth, requireStaffPermission } from './staffAuth';

// Legacy compatibility wrapper:
import { Request, Response, NextFunction } from 'express';
import { requireCustomerAuth } from './customerAuth';
import { requireStaffAuth } from './staffAuth';

export const requireAuth = (allowedRoles: string[] = []) => {
    if (allowedRoles.includes('admin') || allowedRoles.includes('manager')) {
        return requireStaffAuth(allowedRoles as any);
    }
    return requireCustomerAuth();
};

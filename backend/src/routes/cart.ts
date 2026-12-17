import { Router } from 'express';
import { addItem, getCart, updateItem, removeItem, clearCart } from '../controllers/cartController';
import { validateRequest } from '../middleware/validate';
import { CartMutationSchema } from '../schemas';
import { optionalCustomerAuth, rejectStaffSession } from '../middleware/customerAuth';

const router = Router();

router.post('/add', rejectStaffSession, optionalCustomerAuth, validateRequest(CartMutationSchema), addItem);
router.get('/', optionalCustomerAuth, getCart);
router.put('/update', rejectStaffSession, optionalCustomerAuth, validateRequest(CartMutationSchema), updateItem);
router.delete('/remove/:productId', rejectStaffSession, optionalCustomerAuth, removeItem);
router.delete('/clear', rejectStaffSession, optionalCustomerAuth, clearCart);

export default router;

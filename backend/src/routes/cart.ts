import { Router } from 'express';
import { addItem, getCart, updateItem, removeItem, clearCart } from '../controllers/cartController';
import { validateRequest } from '../middleware/validate';
import { CartMutationSchema } from '../schemas';
import { optionalCustomerAuth } from '../middleware/customerAuth';

const router = Router();

router.post('/add', optionalCustomerAuth, validateRequest(CartMutationSchema), addItem);
router.get('/', optionalCustomerAuth, getCart);
router.put('/update', optionalCustomerAuth, validateRequest(CartMutationSchema), updateItem);
router.delete('/remove/:productId', optionalCustomerAuth, removeItem);
router.delete('/clear', optionalCustomerAuth, clearCart);

export default router;

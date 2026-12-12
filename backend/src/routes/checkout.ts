import { Router } from 'express';
import { createCheckoutSession } from '../controllers/checkoutController';
import { validateRequest } from '../middleware/validate';
import { CheckoutSchema } from '../schemas';
import { optionalCustomerAuth } from '../middleware/customerAuth';

const router = Router();

router.post('/', optionalCustomerAuth, validateRequest(CheckoutSchema), createCheckoutSession);

export default router;

import { Router } from 'express';
import multer from 'multer';
import { requireCustomerAuth } from '../middleware/customerAuth';
import { validateRequest } from '../middleware/validate';
import { UpdateProfileSchema } from '../schemas';
import { uploadAvatar, getProfile, updateProfile, getOrders } from '../controllers/profileController';

const router = Router();

// Configure multer to store file in memory and limit size to 5MB
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

router.post('/avatar', requireCustomerAuth(), upload.single('avatar'), uploadAvatar);
router.get('/', requireCustomerAuth(), getProfile);
router.put('/', requireCustomerAuth(), validateRequest(UpdateProfileSchema), updateProfile);
router.get('/orders', requireCustomerAuth(), getOrders);

export default router;

import { Router } from 'express';
import { searchProducts, searchRateLimiter } from '../controllers/searchController';
import { getProductBySlug, getCategories, uploadCategoryImage } from '../controllers/catalogController';
import { 
  createCategory, 
  updateCategory, 
  deleteCategory, 
  createProduct, 
  updateProduct, 
  deleteProduct,
  getAdminProducts,
  getAdminProductById
} from '../controllers/catalogAdminController';
import { validateQuery } from '../middleware/validate';
import { SearchQuerySchema } from '../schemas';
import { requireAuth } from '../middleware/auth';
import multer from 'multer';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
});

const router = Router();

router.get('/search', searchRateLimiter, validateQuery(SearchQuerySchema), searchProducts);
router.get('/products/:slug', getProductBySlug);
router.get('/categories', getCategories);
router.post(
  '/categories/:id/image',
  requireAuth(['manager', 'admin']),
  upload.single('image'),
  uploadCategoryImage
);

// --- Admin Protected CRUD Routes ---
router.post('/categories', requireAuth(['admin']), createCategory);
router.put('/categories/:id', requireAuth(['admin']), updateCategory);
router.delete('/categories/:id', requireAuth(['admin']), deleteCategory);

router.get('/admin/products', requireAuth(['admin', 'manager']), getAdminProducts);
router.get('/admin/products/:id', requireAuth(['admin', 'manager']), getAdminProductById);
router.post('/products', requireAuth(['admin']), upload.array('images', 5), createProduct);
router.put('/products/:id', requireAuth(['admin']), upload.array('images', 5), updateProduct);
router.delete('/products/:id', requireAuth(['admin']), deleteProduct);

export default router;

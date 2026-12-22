import { Router } from 'express';
import { searchProducts, searchRateLimiter } from '../controllers/searchController';
import { getProductBySlug, getCategories, uploadCategoryImage, getPopularProductSlugs } from '../controllers/catalogController';
import { 
  getAdminCategories,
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
import { requireStaffPermission } from '../middleware/staffAuth';
import multer from 'multer';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
});

const router = Router();

// Public catalog routes
router.get('/search', searchRateLimiter, validateQuery(SearchQuerySchema), searchProducts);
router.get('/products/slugs/popular', getPopularProductSlugs);
router.get('/products/:slug', getProductBySlug);
router.get('/categories', getCategories);

// Staff Protected Catalog Management Routes
router.post(
  '/categories/:id/image',
  requireStaffPermission('catalog:write'),
  upload.single('image'),
  uploadCategoryImage
);

router.get('/admin/categories', requireStaffPermission('catalog:read'), getAdminCategories);
router.post('/categories', requireStaffPermission('catalog:write'), createCategory);
router.put('/categories/:id', requireStaffPermission('catalog:write'), updateCategory);
router.delete('/categories/:id', requireStaffPermission('catalog:delete'), deleteCategory);

router.get('/admin/products', requireStaffPermission('catalog:read'), getAdminProducts);
router.get('/admin/products/:id', requireStaffPermission('catalog:read'), getAdminProductById);
router.post('/products', requireStaffPermission('catalog:write'), upload.array('images', 5), createProduct);
router.put('/products/:id', requireStaffPermission('catalog:write'), upload.array('images', 5), updateProduct);
router.delete('/products/:id', requireStaffPermission('catalog:delete'), deleteProduct);

export default router;

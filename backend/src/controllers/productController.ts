import { Request, Response } from 'express';
import { products } from '../db/schema';
import { eq } from 'drizzle-orm';
import { withStaffTransaction } from '../db/utils';
import { bumpCatalogVersion, triggerFrontendRevalidation } from '../lib/cache';
import { supabaseAdmin as supabase } from '../lib/supabase';
import sharp from 'sharp';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractProductStoragePath(url: string): string | null {
  try {
    const urlObj = new URL(url);
    const pathSegments = urlObj.pathname.split('/products/');
    return pathSegments.length > 1 && pathSegments[1] ? pathSegments[1] : null;
  } catch {
    return null;
  }
}

async function cleanupProductStoragePaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  try {
    const { error } = await supabase.storage.from('products').remove(paths);
    if (error) {
      console.error('Failed to remove product images from storage:', error);
    }
  } catch (err) {
    console.error('Unexpected error removing product images from storage:', err);
  }
}

export const uploadProductImages = async (req: Request, res: Response): Promise<void> => {
  const newlyUploadedPaths: string[] = [];
  try {
    const staffId = req.staff?.id;
    if (!staffId) {
      res.status(401).json({ error: 'Staff authentication required' });
      return;
    }

    const productId = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(productId)) {
      res.status(400).json({ error: 'Invalid product ID format' });
      return;
    }
    const files = req.files as Express.Multer.File[];

    if (!files || files.length === 0) {
      res.status(400).json({ error: 'No image files provided.' });
      return;
    }

    // 1. Verify product exists & capture previous image URLs under staff RLS (before transcoding/uploading)
    const existingProduct = await withStaffTransaction(staffId, async (tx) => {
      return await tx.query.products.findFirst({
        where: eq(products.id, productId),
        columns: { id: true, images: true }
      });
    });

    if (!existingProduct) {
      res.status(404).json({ error: 'Product not found' });
      return;
    }

    // 2. Process and upload all files strictly outside DB transactions
    const { fileTypeFromBuffer } = await import('file-type');
    const imageUrls = await Promise.all(
      files.map(async (file, index) => {
        const type = await fileTypeFromBuffer(file.buffer);
        if (!type || !type.mime.startsWith('image/')) {
          throw new Error(`Invalid file type for file ${file.originalname}`);
        }

        const processedImageBuffer = await sharp(file.buffer)
          .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 85 })
          .toBuffer();

        const fileName = `${productId}/${Date.now()}-${index}.webp`;
        const { error: uploadError } = await supabase
          .storage
          .from('products')
          .upload(fileName, processedImageBuffer, {
            contentType: 'image/webp',
            upsert: false
          });

        if (uploadError) {
          throw new Error(`Failed to upload ${file.originalname}`);
        }

        newlyUploadedPaths.push(fileName);
        const { data: { publicUrl } } = supabase
          .storage
          .from('products')
          .getPublicUrl(fileName);

        return publicUrl;
      })
    );

    // 3. Update database under staff RLS
    await withStaffTransaction(staffId, async (tx) => {
      await tx.update(products)
        .set({ images: imageUrls })
        .where(eq(products.id, productId));
    });

    // 4. Strictly post-commit: remove superseded old images from Storage
    if (Array.isArray(existingProduct.images) && existingProduct.images.length > 0) {
      const oldPaths = (existingProduct.images as string[])
        .map(extractProductStoragePath)
        .filter((p): p is string => Boolean(p));
      await cleanupProductStoragePaths(oldPaths);
    }

    // 5. Invalidate Redis catalog/search caches & Next.js revalidation tags (R2 M4)
    await bumpCatalogVersion();
    triggerFrontendRevalidation(['products', 'catalog']).catch(console.error);

    res.status(200).json({
      message: 'Product images uploaded successfully',
      images: imageUrls
    });
  } catch (error: any) {
    await cleanupProductStoragePaths(newlyUploadedPaths);
    console.error('Error uploading product images:', error);
    const status = typeof error?.message === 'string' && error.message.startsWith('Invalid file type') ? 400 : 500;
    res.status(status).json({ error: error.message || 'Internal server error during upload.' });
  }
};

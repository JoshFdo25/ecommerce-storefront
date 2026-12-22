import { Request, Response } from 'express';
import crypto from 'crypto';
import { db } from '../db';
import { products, categories } from '../db/schema';
import { eq, and, or, desc, isNull, notInArray, aliasedTable } from 'drizzle-orm';
import { withStaffTransaction } from '../db/utils';
import { bumpCatalogVersion, getCachedCategories, getCachedCategorySnapshot, triggerFrontendRevalidation } from '../lib/cache';
import {
    supabaseAdmin as supabase,
    extractStorageObjectPath,
    removeStorageObjectsSafely,
} from '../lib/supabase';
import sharp from 'sharp';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const getProductBySlug = async (req: Request, res: Response) => {
    try {
        const slug = String(req.params.slug || '');

        const parentCategories = aliasedTable(categories, 'parent_categories');
        const result = await db
            .select({
                id: products.id,
                name: products.name,
                slug: products.slug,
                description: products.description,
                price: products.price,
                stock_quantity: products.stockQuantity,
                max_per_order: products.maxPerOrder,
                attributes: products.attributes,
                images: products.images,
                category_name: categories.name,
                category_slug: categories.slug,
                parent_category_name: parentCategories.name,
                parent_category_slug: parentCategories.slug,
            })
            .from(products)
            .leftJoin(categories, eq(products.categoryId, categories.id))
            .leftJoin(parentCategories, eq(categories.parentId, parentCategories.id))
            .where(
                and(
                    eq(products.slug, slug),
                    eq(products.isActive, true),
                    // Hide products belonging to Draft categories (or subcategories under a Draft parent)
                    or(
                        isNull(products.categoryId),
                        and(
                            eq(categories.isActive, true),
                            or(isNull(categories.parentId), eq(parentCategories.isActive, true))
                        )
                    )
                )
            )
            .limit(1);

        if (result.length === 0) {
            return res.status(404).json({ error: 'Product not found' });
        }

        return res.json(result[0]);
    } catch (error) {
        console.error('Error fetching product by slug:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getPopularProductSlugs = async (req: Request, res: Response) => {
    try {
        // Deterministic ordering aligned with idx_products_active_newest (R3 L4),
        // skipping Draft categories using the Redis-cached snapshot (zero extra joins).
        const { inactiveCategoryIds } = await getCachedCategorySnapshot().catch(() => ({
            categories: [],
            inactiveCategoryIds: [] as string[],
        }));

        const whereClause =
            inactiveCategoryIds.length > 0
                ? and(
                    eq(products.isActive, true),
                    or(isNull(products.categoryId), notInArray(products.categoryId, inactiveCategoryIds))
                )
                : eq(products.isActive, true);

        const result = await db
            .select({ slug: products.slug })
            .from(products)
            .where(whereClause)
            .orderBy(desc(products.createdAt), desc(products.id))
            .limit(100);

        return res.json(result);
    } catch (error) {
        console.error('Error fetching popular product slugs:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getCategories = async (req: Request, res: Response) => {
    try {
        const result = await getCachedCategories();
        return res.json(result);
    } catch (error) {
        console.error('Error fetching categories:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const uploadCategoryImage = async (req: Request, res: Response): Promise<void> => {
    let newlyUploadedPath: string | null = null;
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            res.status(401).json({ error: 'Staff authentication required' });
            return;
        }

        const categoryId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(categoryId)) {
            res.status(400).json({ error: 'Invalid category identifier' });
            return;
        }

        const file = req.file as Express.Multer.File;
        if (!file) {
            res.status(400).json({ error: 'No image file provided.' });
            return;
        }

        // 1. Verify category exists under staff RLS before doing any CPU or Storage work (R3 M2)
        const existingCategory = await withStaffTransaction(staffId, async (tx) => {
            return await tx.query.categories.findFirst({
                where: eq(categories.id, categoryId),
                columns: { id: true, imageUrl: true }
            });
        });

        if (!existingCategory) {
            res.status(404).json({ error: 'Category not found' });
            return;
        }

        // 2. Validate magic bytes, transcode, and upload strictly OUTSIDE DB transactions
        //    and BEFORE removing any existing live image (R3 M2)
        const { fileTypeFromBuffer } = await import('file-type');
        const type = await fileTypeFromBuffer(file.buffer);
        if (!type || !type.mime.startsWith('image/')) {
            res.status(400).json({ error: `Invalid file type for file ${file.originalname}` });
            return;
        }

        const processedImageBuffer = await sharp(file.buffer)
            .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
            .webp({ quality: 85 })
            .toBuffer();

        const fileName = `${categoryId}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.webp`;
        const { error: uploadError } = await supabase
            .storage
            .from('categories')
            .upload(fileName, processedImageBuffer, {
                contentType: 'image/webp',
                upsert: false
            });

        if (uploadError) {
            throw new Error(`Failed to upload ${file.originalname}`);
        }
        newlyUploadedPath = fileName;

        const { data: { publicUrl } } = supabase
            .storage
            .from('categories')
            .getPublicUrl(fileName);

        // 3. Persist the new image URL inside a tight millisecond-only DB transaction (R3 M2)
        const txResult = await withStaffTransaction(staffId, async (tx) => {
            const [currentRow] = await tx
                .select({ imageUrl: categories.imageUrl })
                .from(categories)
                .where(eq(categories.id, categoryId))
                .limit(1);

            if (!currentRow) {
                return { notFound: true as const };
            }

            const [updated] = await tx
                .update(categories)
                .set({ imageUrl: publicUrl })
                .where(eq(categories.id, categoryId))
                .returning({ id: categories.id });

            if (!updated) {
                return { notFound: true as const };
            }

            return {
                notFound: false as const,
                committedOldImageUrl: currentRow.imageUrl,
            };
        });

        if (txResult.notFound) {
            await removeStorageObjectsSafely('categories', [newlyUploadedPath]);
            newlyUploadedPath = null;
            res.status(404).json({ error: 'Category not found' });
            return;
        }

        // DB commit succeeded — clear rollback tracker so catch cannot delete the live image
        newlyUploadedPath = null;

        // 4. Strictly POST-COMMIT: delete superseded old image safely (never before commit! — R3 M2)
        if (txResult.committedOldImageUrl && txResult.committedOldImageUrl !== publicUrl) {
            const oldPath = extractStorageObjectPath(txResult.committedOldImageUrl, 'categories');
            if (oldPath) {
                await removeStorageObjectsSafely('categories', [oldPath]);
            }
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'catalog']).catch(console.error);

        res.status(200).json({
            message: 'Category image uploaded successfully',
            imageUrl: publicUrl
        });
    } catch (error: any) {
        if (newlyUploadedPath) {
            await removeStorageObjectsSafely('categories', [newlyUploadedPath]);
        }
        console.error('Error uploading category image:', error);
        res.status(500).json({ error: error.message || 'Internal server error during upload.' });
    }
};

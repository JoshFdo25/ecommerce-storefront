import { Request, Response } from 'express';
import crypto from 'crypto';
import { categories, products } from '../db/schema';
import { eq, sql, and, desc, asc } from 'drizzle-orm';
import sharp from 'sharp';
import DOMPurify from 'isomorphic-dompurify';
import { z } from 'zod';
import { withStaffTransaction } from '../db/utils';
import { bumpCatalogVersion, triggerFrontendRevalidation } from '../lib/cache';
import {
    supabaseAdmin as supabase,
    extractStorageObjectPath,
    removeStorageObjectsSafely,
} from '../lib/supabase';
import { canonicalizeProductAttributes, toSmartTitleCase } from '../utils/attributeUtils';

// --- Category CRUD ---

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function getPgErrorCode(error: any): string | undefined {
    return error?.code || error?.cause?.code;
}

function getPgErrorMessage(error: any): string {
    return String(error?.cause?.message || error?.message || '');
}

function mapCategoryConstraintError(pgCode: string | undefined, pgMsg: string): { status: number; error: string } | null {
    if (pgCode === '23505') {
        return { status: 409, error: 'Slug must be unique' };
    }
    if (pgCode === '23503') {
        return { status: 400, error: 'Parent category not found' };
    }
    if (pgCode === '23514') {
        if (/deeper than 2 levels/i.test(pgMsg)) {
            return { status: 400, error: 'Subcategories cannot be nested deeper than 2 levels' };
        }
        if (/with subcategories cannot become a subcategory/i.test(pgMsg)) {
            return { status: 400, error: 'A parent category with subcategories cannot become a subcategory' };
        }
        if (/own parent|parent_not_self/i.test(pgMsg)) {
            return { status: 400, error: 'A category cannot be its own parent' };
        }
        if (/display_order/i.test(pgMsg)) {
            return { status: 400, error: 'Display order must be 0 or greater' };
        }
        return { status: 400, error: 'Invalid category hierarchy or configuration' };
    }
    return null;
}

const CategorySchema = z.object({
    name: z.string().trim().min(1, 'Category name is required').max(100),
    slug: z
        .string()
        .trim()
        .toLowerCase()
        .min(1, 'Category slug is required')
        .max(100)
        .regex(SLUG_REGEX, 'Slug may only contain lowercase letters, numbers, and hyphens'),
    parentId: z.string().uuid().optional().nullable(),
    attributeTemplate: z.array(z.string()).optional(),
    displayOrder: z.coerce.number().int().min(0).max(9999).optional(),
    isActive: z.boolean().optional(),
});

const UpdateCategorySchema = CategorySchema.partial().extend({
    removeImage: z.boolean().optional(),
});

export const getAdminCategories = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const result = await withStaffTransaction(staffId, async (tx) => {
            const rows = await tx
                .select({
                    id: categories.id,
                    name: categories.name,
                    slug: categories.slug,
                    parentId: categories.parentId,
                    imageUrl: categories.imageUrl,
                    attributeTemplate: categories.attributeTemplate,
                    displayOrder: categories.displayOrder,
                    isActive: categories.isActive,
                    directProductCount: sql<number>`cast(count(${products.id}) as integer)`,
                })
                .from(categories)
                .leftJoin(
                    products,
                    and(eq(products.categoryId, categories.id), eq(products.isActive, true))
                )
                .groupBy(categories.id)
                .orderBy(asc(categories.displayOrder), asc(categories.name));

            const rowById = new Map<string, (typeof rows)[number]>();
            const childrenMap = new Map<string, string[]>();
            const directCountMap = new Map<string, number>();

            for (const row of rows) {
                rowById.set(row.id, row);
                directCountMap.set(row.id, Number(row.directProductCount) || 0);
                if (row.parentId) {
                    const list = childrenMap.get(row.parentId) || [];
                    list.push(row.id);
                    childrenMap.set(row.parentId, list);
                }
            }

            const getRolledUpCount = (catId: string, visited = new Set<string>()): number => {
                if (visited.has(catId)) return 0;
                visited.add(catId);
                let total = directCountMap.get(catId) || 0;
                const childIds = childrenMap.get(catId) || [];
                for (const childId of childIds) {
                    total += getRolledUpCount(childId, visited);
                }
                return total;
            };

            return rows.map((row: (typeof rows)[number]) => {
                const { directProductCount, attributeTemplate, ...cat } = row;
                const parentRow = cat.parentId ? rowById.get(cat.parentId) : undefined;
                const effectivelyActive = Boolean(cat.isActive) && (!cat.parentId || Boolean(parentRow?.isActive));
                return {
                    ...cat,
                    displayOrder: Number(cat.displayOrder) || 0,
                    isActive: Boolean(cat.isActive),
                    effectivelyActive,
                    attributeTemplate: Array.isArray(attributeTemplate) ? (attributeTemplate as string[]) : [],
                    directProductCount: Number(directProductCount) || 0,
                    productCount: getRolledUpCount(cat.id),
                    subcategoryCount: (childrenMap.get(cat.id) || []).length,
                };
            });
        });

        return res.json(result);
    } catch (error) {
        console.error('Get admin categories error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const createCategory = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const validatedData = CategorySchema.parse(req.body);
        if (validatedData.attributeTemplate) {
            validatedData.attributeTemplate = Array.from(
                new Set(
                    validatedData.attributeTemplate
                        .map(k => toSmartTitleCase(k.trim()))
                        .filter(Boolean)
                )
            );
        }

        const txResult = await withStaffTransaction(staffId, async (tx) => {
            if (validatedData.parentId) {
                const [parent] = await tx
                    .select({ id: categories.id, parentId: categories.parentId })
                    .from(categories)
                    .where(eq(categories.id, validatedData.parentId))
                    .limit(1);

                if (!parent) {
                    return { status: 400 as const, error: 'Parent category not found' };
                }
                if (parent.parentId !== null) {
                    return { status: 400 as const, error: 'Subcategories cannot be nested deeper than 2 levels' };
                }
            }

            const [category] = await tx.insert(categories).values(validatedData).returning();
            return { status: 201 as const, category };
        });

        if (txResult.status !== 201) {
            return res.status(txResult.status).json({ error: txResult.error });
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.status(201).json(txResult.category);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues });
        const mapped = mapCategoryConstraintError(getPgErrorCode(error), getPgErrorMessage(error));
        if (mapped) return res.status(mapped.status).json({ error: mapped.error });
        console.error('Create category error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateCategory = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid category ID format' });
        }

        const { removeImage, ...validatedData } = UpdateCategorySchema.parse(req.body);
        if (validatedData.parentId && validatedData.parentId === id) {
            return res.status(400).json({ error: 'A category cannot be its own parent' });
        }
        if (validatedData.attributeTemplate) {
            validatedData.attributeTemplate = Array.from(
                new Set(
                    validatedData.attributeTemplate
                        .map(k => toSmartTitleCase(k.trim()))
                        .filter(Boolean)
                )
            );
        }

        const txResult = await withStaffTransaction(staffId, async (tx) => {
            const [existing] = await tx
                .select({
                    id: categories.id,
                    parentId: categories.parentId,
                    imageUrl: categories.imageUrl,
                })
                .from(categories)
                .where(eq(categories.id, id))
                .limit(1);

            if (!existing) {
                return { status: 404 as const, error: 'Category not found' };
            }

            if (validatedData.parentId) {
                const [parent] = await tx
                    .select({ id: categories.id, parentId: categories.parentId })
                    .from(categories)
                    .where(eq(categories.id, validatedData.parentId))
                    .limit(1);

                if (!parent) {
                    return { status: 400 as const, error: 'Parent category not found' };
                }
                if (parent.parentId !== null) {
                    return { status: 400 as const, error: 'Subcategories cannot be nested deeper than 2 levels' };
                }

                const existingChildren = await tx
                    .select({ id: categories.id })
                    .from(categories)
                    .where(eq(categories.parentId, id))
                    .limit(1);
                if (existingChildren.length > 0) {
                    return {
                        status: 400 as const,
                        error: 'A parent category with subcategories cannot become a subcategory',
                    };
                }
            }

            const setPayload: Record<string, unknown> = { ...validatedData };
            if (removeImage) {
                setPayload.imageUrl = null;
            }

            if (Object.keys(setPayload).length === 0) {
                const [unchanged] = await tx
                    .select()
                    .from(categories)
                    .where(eq(categories.id, id))
                    .limit(1);
                return { status: 200 as const, category: unchanged, removedImageUrl: null as string | null };
            }

            const [category] = await tx
                .update(categories)
                .set(setPayload)
                .where(eq(categories.id, id))
                .returning();

            if (!category) {
                return { status: 404 as const, error: 'Category not found' };
            }

            return {
                status: 200 as const,
                category,
                removedImageUrl: removeImage ? existing.imageUrl : null,
            };
        });

        if (txResult.status !== 200) {
            return res.status(txResult.status).json({ error: txResult.error });
        }

        // Strictly post-commit Storage cleanup when removing an existing category image
        if (txResult.removedImageUrl) {
            const oldPath = extractStorageObjectPath(txResult.removedImageUrl, 'categories');
            if (oldPath) {
                await removeStorageObjectsSafely('categories', [oldPath]);
            }
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json(txResult.category);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues });
        const mapped = mapCategoryConstraintError(getPgErrorCode(error), getPgErrorMessage(error));
        if (mapped) return res.status(mapped.status).json({ error: mapped.error });
        console.error('Update category error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteCategory = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid category ID format' });
        }

        const txResult = await withStaffTransaction(staffId, async (tx) => {
            // 1. Subcategory FK Safety Check (prevents orphaning child categories)
            const childCategories = await tx
                .select({ id: categories.id })
                .from(categories)
                .where(eq(categories.parentId, id))
                .limit(1);
            if (childCategories.length > 0) {
                return {
                    status: 400 as const,
                    error: 'Cannot delete category: Please delete or reassign its subcategories first.',
                };
            }

            // 2. Linked Products FK Safety Check
            const linkedProducts = await tx
                .select({ id: products.id })
                .from(products)
                .where(eq(products.categoryId, id))
                .limit(1);
            if (linkedProducts.length > 0) {
                return {
                    status: 400 as const,
                    error: 'Cannot delete category: Please reassign or delete the products linked to this category first.',
                };
            }

            // 3. Fetch and delete category atomically under staff RLS
            const [category] = await tx.delete(categories).where(eq(categories.id, id)).returning();
            if (!category) {
                return { status: 404 as const, error: 'Category not found' };
            }
            return { status: 200 as const, category };
        });

        if (txResult.status !== 200) {
            return res.status(txResult.status).json({ error: txResult.error });
        }

        if (txResult.category.imageUrl) {
            const oldPath = extractStorageObjectPath(txResult.category.imageUrl, 'categories');
            if (oldPath) {
                await removeStorageObjectsSafely('categories', [oldPath]);
            }
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json({ message: 'Category deleted successfully' });
    } catch (error: any) {
        if (getPgErrorCode(error) === '23503') {
            return res.status(400).json({
                error: 'Cannot delete category while linked products or subcategories exist.',
            });
        }
        console.error('Delete category error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

// --- Product CRUD ---

const ProductSchema = z.object({
    name: z.string().min(1),
    slug: z.string().min(1),
    description: z.string().optional(),
    price: z.coerce.number().int().min(0),
    stockQuantity: z.coerce.number().int().min(0),
    maxPerOrder: z.coerce.number().int().min(1).nullable().optional(),
    categoryId: z.string().uuid().nullable().optional(),
    attributes: z.string().optional(), // JSON string
    existingImages: z.string().optional(), // JSON string array for PUT order mapping
});

class CatalogInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CatalogInputError';
    }
}

function escapeSqlLikePattern(value: string): string {
    return value.replace(/[\\%_]/g, '\\$&');
}

function parseJsonField<T>(raw: string | undefined, fieldName: string): T | undefined {
    if (raw === undefined || raw === '') return undefined;
    try {
        return JSON.parse(raw) as T;
    } catch {
        throw new CatalogInputError(`Invalid JSON in field "${fieldName}"`);
    }
}

function extractProductStoragePath(url: string): string | null {
    try {
        const urlObj = new URL(url);
        const segments = urlObj.pathname.split('/products/');
        return segments.length > 1 && segments[1] ? segments[1] : null;
    } catch {
        return null;
    }
}

async function cleanupProductStoragePaths(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    try {
        const { error } = await supabase.storage.from('products').remove(paths);
        if (error) {
            console.error('[CatalogAdmin] Failed to cleanup product storage paths:', error.message);
        }
    } catch (err) {
        console.error('[CatalogAdmin] Unexpected error cleaning up product storage paths:', err);
    }
}

const processImage = async (
    buffer: Buffer,
    originalName: string,
    productId: string,
    uploadedPathsTracker: string[]
): Promise<string> => {
    // Dynamic import for ESM file-type
    const { fileTypeFromBuffer } = await import('file-type');
    const type = await fileTypeFromBuffer(buffer);
    if (!type || !type.mime.startsWith('image/')) {
        throw new CatalogInputError(`Invalid file type: ${originalName}`);
    }

    const processedBuffer = await sharp(buffer)
        .resize(1000, 1000, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();

    const fileName = `${productId}/${Date.now()}-${Math.random().toString(36).substring(7)}.webp`;
    const { error } = await supabase.storage.from('products').upload(fileName, processedBuffer, {
        contentType: 'image/webp',
        upsert: false
    });

    if (error) throw new Error(`Upload failed: ${error.message}`);
    uploadedPathsTracker.push(fileName);
    const { data: { publicUrl } } = supabase.storage.from('products').getPublicUrl(fileName);
    return publicUrl;
};

export const createProduct = async (req: Request, res: Response) => {
    const uploadedPaths: string[] = [];
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const validatedData = ProductSchema.parse(req.body);
        const { existingImages, attributes, description, ...productData } = validatedData;

        // 1. Sanitize, parse, and canonicalize attributes strictly OUTSIDE DB transactions (H1)
        const safeDescription = description ? DOMPurify.sanitize(description) : null;
        const parsedAttributes = parseJsonField<Record<string, unknown>>(attributes, 'attributes') ?? null;
        const canonicalAttributes = parsedAttributes
            ? await canonicalizeProductAttributes(parsedAttributes, productData.categoryId)
            : null;

        // 2. Pre-generate product UUID and transcode/upload images strictly OUTSIDE DB transactions (H1)
        const preGeneratedProductId = crypto.randomUUID();
        const files = req.files as Express.Multer.File[] | undefined;
        const imageUrls = files && files.length > 0
            ? await Promise.all(files.map((f) => processImage(f.buffer, f.originalname, preGeneratedProductId, uploadedPaths)))
            : [];

        // 3. Persist product in a tight millisecond-only DB transaction (0 external I/O inside tx)
        const newProduct = await withStaffTransaction(staffId, async (tx) => {
            const [inserted] = await tx.insert(products).values({
                id: preGeneratedProductId,
                ...productData,
                description: safeDescription,
                attributes: canonicalAttributes,
                images: imageUrls
            }).returning();

            return inserted;
        });

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.status(201).json(newProduct);
    } catch (error: any) {
        // Roll back any newly uploaded Storage files so failed creates never leak orphan objects
        await cleanupProductStoragePaths(uploadedPaths);

        if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues });
        if (error instanceof CatalogInputError) return res.status(400).json({ error: error.message });
        if (error?.code === '23505' || error?.cause?.code === '23505') {
            return res.status(409).json({ error: 'Slug must be unique' });
        }
        if (error?.code === '23503' || error?.cause?.code === '23503') {
            return res.status(400).json({ error: 'Category not found' });
        }
        console.error('Create product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateProduct = async (req: Request, res: Response) => {
    const newlyUploadedPaths: string[] = [];
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid product ID format' });
        }
        const validatedData = ProductSchema.partial().parse(req.body);
        const { existingImages, attributes, description, ...productData } = validatedData;

        const safeDescription = description !== undefined ? DOMPurify.sanitize(description) : undefined;
        const parsedAttributes = parseJsonField<Record<string, unknown>>(attributes, 'attributes');
        const parsedExistingImages = parseJsonField<unknown>(existingImages, 'existingImages');
        if (parsedExistingImages !== undefined && !Array.isArray(parsedExistingImages)) {
            throw new CatalogInputError('Field "existingImages" must be a JSON array');
        }

        // 1. Fast read-only check under staff RLS so 404 exits before any CPU/Storage work (H1)
        const existingProduct = await withStaffTransaction(staffId, async (tx) => {
            const [row] = await tx
                .select({
                    id: products.id,
                    categoryId: products.categoryId,
                    images: products.images,
                })
                .from(products)
                .where(eq(products.id, id))
                .limit(1);
            return row || null;
        });

        if (!existingProduct) {
            return res.status(404).json({ error: 'Product not found' });
        }

        // 2. Canonicalize attributes strictly OUTSIDE any DB transaction (prevents nested pool checkout deadlock — H1)
        let canonicalAttributes: Record<string, string[]> | null | undefined = undefined;
        if (parsedAttributes !== undefined) {
            const targetCategoryId = productData.categoryId !== undefined ? productData.categoryId : existingProduct.categoryId;
            canonicalAttributes = await canonicalizeProductAttributes(parsedAttributes, targetCategoryId);
        }

        // 3. Transcode and upload new files strictly OUTSIDE any DB transaction (H1)
        const files = req.files as Express.Multer.File[] | undefined;
        const newImageUrls = files && files.length > 0
            ? await Promise.all(files.map((f) => processImage(f.buffer, f.originalname, id, newlyUploadedPaths)))
            : [];

        // 4. Stitch final image order (preserving existing URLs if `existingImages` was omitted with no uploads)
        const previousImages: string[] = Array.isArray(existingProduct.images) ? existingProduct.images : [];
        const hasImageChange = parsedExistingImages !== undefined || newImageUrls.length > 0;
        let finalImageOrder: string[] | undefined = undefined;

        if (hasImageChange) {
            const requestedExistingUrls: string[] =
                parsedExistingImages !== undefined
                    ? parsedExistingImages.map((u) => String(u))
                    : previousImages;

            let fileIndex = 0;
            finalImageOrder = requestedExistingUrls
                .map((urlOrMarker) => {
                    if (urlOrMarker === 'NEW_IMAGE_MARKER' && fileIndex < newImageUrls.length) {
                        return newImageUrls[fileIndex++]!;
                    }
                    return urlOrMarker;
                })
                .filter((url) => url !== 'NEW_IMAGE_MARKER');

            // Append any leftover new images if markers were fewer than files
            while (fileIndex < newImageUrls.length) {
                finalImageOrder.push(newImageUrls[fileIndex++]!);
            }
        }

        const updatePayload: Record<string, unknown> = { ...productData };
        if (safeDescription !== undefined) updatePayload.description = safeDescription;
        if (canonicalAttributes !== undefined) updatePayload.attributes = canonicalAttributes;
        if (finalImageOrder !== undefined) updatePayload.images = finalImageOrder;

        // 5. Commit product update in a tight millisecond-only DB transaction (0 external I/O inside tx — H1)
        const txResult = await withStaffTransaction(staffId, async (tx) => {
            const [currentRow] = await tx
                .select({ images: products.images })
                .from(products)
                .where(eq(products.id, id))
                .limit(1);

            if (!currentRow) return { notFound: true as const };

            const [updatedProduct] = await tx
                .update(products)
                .set(updatePayload)
                .where(eq(products.id, id))
                .returning();

            if (!updatedProduct) return { notFound: true as const };

            return {
                notFound: false as const,
                product: updatedProduct,
                committedOldImages: Array.isArray(currentRow.images) ? (currentRow.images as string[]) : [],
            };
        });

        if (txResult.notFound) {
            await cleanupProductStoragePaths(newlyUploadedPaths);
            return res.status(404).json({ error: 'Product not found' });
        }

        // 6. Strictly POST-COMMIT: delete removed old images from Supabase Storage (never delete before commit! — H1)
        if (finalImageOrder !== undefined) {
            const retainedUrls = new Set(finalImageOrder);
            const pathsToDelete = txResult.committedOldImages
                .filter((url) => !retainedUrls.has(url))
                .map(extractProductStoragePath)
                .filter((p): p is string => Boolean(p));

            await cleanupProductStoragePaths(pathsToDelete);
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json(txResult.product);
    } catch (error: any) {
        // Roll back newly uploaded files if DB update failed; old live images remain untouched!
        await cleanupProductStoragePaths(newlyUploadedPaths);

        if (error instanceof z.ZodError) return res.status(400).json({ error: error.issues });
        if (error instanceof CatalogInputError) return res.status(400).json({ error: error.message });
        if (error?.code === '23505' || error?.cause?.code === '23505') {
            return res.status(409).json({ error: 'Slug must be unique' });
        }
        if (error?.code === '23503' || error?.cause?.code === '23503') {
            return res.status(400).json({ error: 'Category not found' });
        }
        console.error('Update product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteProduct = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid product ID format' });
        }

        const txResult = await withStaffTransaction(staffId, async (tx) => {
            const [oldProduct] = await tx.select().from(products).where(eq(products.id, id));
            if (!oldProduct) return { notFound: true as const };

            // Soft delete
            await tx.update(products).set({ isActive: false, images: [] }).where(eq(products.id, id));
            return { notFound: false as const, oldImages: oldProduct.images };
        });

        if (txResult.notFound) {
            return res.status(404).json({ error: 'Product not found' });
        }

        // Explicitly command Supabase Storage to cleanup after transaction commits
        if (Array.isArray(txResult.oldImages) && txResult.oldImages.length > 0) {
            const pathsToDelete = (txResult.oldImages as string[])
                .map(extractProductStoragePath)
                .filter((p): p is string => Boolean(p));

            await cleanupProductStoragePaths(pathsToDelete);
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json({ message: 'Product soft-deleted and images cleaned up' });
    } catch (error) {
        console.error('Delete product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getAdminProducts = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        // Clamp page (>= 1) and limit (1..100) to prevent negative offsets and unbounded table dumps (H2)
        const rawPage = Number.parseInt(String(req.query.page ?? '1'), 10);
        const rawLimit = Number.parseInt(String(req.query.limit ?? '10'), 10);
        const page = Number.isFinite(rawPage) ? Math.max(1, rawPage) : 1;
        const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 10;
        const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 100) : '';
        const sort = typeof req.query.sort === 'string' ? req.query.sort : 'createdAt';
        const order = typeof req.query.order === 'string' ? req.query.order : 'desc';

        const offset = (page - 1) * limit;

        // Base conditions: only fetch active products
        const conditions = [eq(products.isActive, true)];

        if (search) {
            // Use GIN-indexed search_vector + punctuation-safe websearch_to_tsquery (prevents 42601 crashes)
            // paired with escaped ILIKE (accelerated by name_trgm_idx for >= 3 chars) for partial/SKU matches (H2).
            const likePattern = `%${escapeSqlLikePattern(search)}%`;
            conditions.push(
                sql`(
                    ${products.searchVector} @@ websearch_to_tsquery('english', ${search})
                    OR ${products.name} ILIKE ${likePattern} ESCAPE '\\'
                )`
            );
        }

        const whereClause = and(...conditions);

        const orderFn = order === 'asc' ? asc : desc;
        const orderByClause =
            sort === 'price'
                ? [orderFn(products.price), orderFn(products.id)]
                : sort === 'name'
                    ? [orderFn(products.name), orderFn(products.id)]
                    : sort === 'stockQuantity'
                        ? [orderFn(products.stockQuantity), orderFn(products.id)]
                        : [orderFn(products.createdAt), orderFn(products.id)];

        const { paginatedProducts, total } = await withStaffTransaction(staffId, async (tx) => {
            const rows = await tx.select({
                id: products.id,
                name: products.name,
                slug: products.slug,
                price: products.price,
                stockQuantity: products.stockQuantity,
                images: products.images,
                categoryId: products.categoryId,
                categoryName: categories.name,
                isActive: products.isActive,
                createdAt: products.createdAt,
            })
            .from(products)
            .leftJoin(categories, eq(products.categoryId, categories.id))
            .where(whereClause)
            .orderBy(...orderByClause)
            .limit(limit)
            .offset(offset);

            const [totalCountResult] = await tx.select({ count: sql<number>`cast(count(*) as integer)` })
                .from(products)
                .where(whereClause);

            return {
                paginatedProducts: rows,
                total: Number(totalCountResult?.count || 0),
            };
        });

        const totalPages = Math.ceil(total / limit);

        return res.json({
            products: paginatedProducts,
            total,
            page,
            totalPages
        });
    } catch (error) {
        console.error('Get admin products error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getAdminProductById = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
            return res.status(400).json({ error: 'Invalid product ID format' });
        }
        const [product] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.select().from(products).where(eq(products.id, id));
        });
        
        if (!product) {
            return res.status(404).json({ error: 'Product not found' });
        }
        
        return res.json(product);
    } catch (error) {
        console.error('Get admin product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

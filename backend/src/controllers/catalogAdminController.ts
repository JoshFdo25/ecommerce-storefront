import { Request, Response } from 'express';
import { categories, products } from '../db/schema';
import { eq, sql, and, desc, asc } from 'drizzle-orm';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import DOMPurify from 'isomorphic-dompurify';
import { z } from 'zod';
import { withStaffTransaction } from '../db/utils';
import { bumpCatalogVersion, triggerFrontendRevalidation } from '../lib/cache';
import { canonicalizeProductAttributes, toSmartTitleCase } from '../utils/attributeUtils';
const supabaseUrl = process.env.SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseKey);

// --- Category CRUD ---

const CategorySchema = z.object({
    name: z.string().min(1),
    slug: z.string().min(1),
    parentId: z.string().uuid().optional().nullable(),
    attributeTemplate: z.array(z.string()).optional(),
});

export const createCategory = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const validatedData = CategorySchema.parse(req.body);
        if (validatedData.attributeTemplate) {
            validatedData.attributeTemplate = validatedData.attributeTemplate
                .map(k => toSmartTitleCase(k.trim()))
                .filter(Boolean);
        }
        const [category] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.insert(categories).values(validatedData).returning();
        });
        
        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);
        
        return res.status(201).json(category);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors });
        if (error.code === '23505') return res.status(409).json({ error: 'Slug must be unique' });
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

        const id = String(req.params.id);
        const validatedData = CategorySchema.partial().parse(req.body);
        if (validatedData.attributeTemplate) {
            validatedData.attributeTemplate = validatedData.attributeTemplate
                .map(k => toSmartTitleCase(k.trim()))
                .filter(Boolean);
        }
        
        const [category] = await withStaffTransaction(staffId, async (tx) => {
            return await tx.update(categories)
                .set(validatedData)
                .where(eq(categories.id, id))
                .returning();
        });
            
        if (!category) return res.status(404).json({ error: 'Category not found' });
        
        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json(category);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors });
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

        const id = String(req.params.id);

        const txResult = await withStaffTransaction(staffId, async (tx) => {
            // 1. FK Safety Check
            const linkedProducts = await tx.select({ id: products.id }).from(products).where(eq(products.categoryId, id)).limit(1);
            if (linkedProducts.length > 0) {
                return { status: 400 as const, error: "Cannot delete category: Please reassign or delete the products linked to this category first." };
            }

            // 2. Fetch and delete category atomically under staff RLS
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
            const urlObj = new URL(txResult.category.imageUrl);
            const pathSegments = urlObj.pathname.split('/categories/');
            const oldPath = pathSegments.length > 1 ? pathSegments[1] : null;
            if (oldPath) {
                await supabase.storage.from('categories').remove([oldPath]);
            }
        }
        
        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json({ message: 'Category deleted successfully' });
    } catch (error) {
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

const processImage = async (buffer: Buffer, originalName: string, id: string) => {
    // Dynamic import for ESM file-type
    const { fileTypeFromBuffer } = await import('file-type');
    const type = await fileTypeFromBuffer(buffer);
    if (!type || !type.mime.startsWith('image/')) throw new Error(`Invalid file type: ${originalName}`);

    const processedBuffer = await sharp(buffer)
        .resize(1000, 1000, { fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();

    const fileName = `${id}/${Date.now()}-${Math.random().toString(36).substring(7)}.webp`;
    const { error } = await supabase.storage.from('products').upload(fileName, processedBuffer, {
        contentType: 'image/webp',
        upsert: false
    });

    if (error) throw new Error(`Upload failed: ${error.message}`);
    const { data: { publicUrl } } = supabase.storage.from('products').getPublicUrl(fileName);
    return publicUrl;
};

export const createProduct = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const validatedData = ProductSchema.parse(req.body);
        const { existingImages, attributes, description, ...productData } = validatedData;

        // XSS sanitization & Attribute Canonicalization
        const safeDescription = description ? DOMPurify.sanitize(description) : null;
        const parsedAttributes = attributes ? JSON.parse(attributes) : null;
        const canonicalAttributes = parsedAttributes 
            ? await canonicalizeProductAttributes(parsedAttributes, productData.categoryId) 
            : null;

        const result = await withStaffTransaction(staffId, async (tx) => {
            const [newProduct] = await tx.insert(products).values({
                ...productData,
                description: safeDescription,
                attributes: canonicalAttributes,
                images: []
            }).returning();

            const files = req.files as Express.Multer.File[];
            let imageUrls: string[] = [];

            if (files && files.length > 0) {
                imageUrls = await Promise.all(files.map(f => processImage(f.buffer, f.originalname, newProduct.id)));
                await tx.update(products).set({ images: imageUrls }).where(eq(products.id, newProduct.id));
            }

            return { ...newProduct, images: imageUrls };
        });

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.status(201).json(result);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors });
        if (error.code === '23505') return res.status(409).json({ error: 'Slug must be unique' });
        console.error('Create product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const updateProduct = async (req: Request, res: Response) => {
    try {
        const staffId = req.staff?.id;
        if (!staffId) {
            return res.status(401).json({ error: 'Staff authentication required' });
        }

        const id = String(req.params.id);
        const validatedData = ProductSchema.partial().parse(req.body);
        const { existingImages, attributes, description, ...productData } = validatedData;

        const safeDescription = description ? DOMPurify.sanitize(description) : undefined;
        const parsedAttributes = attributes ? JSON.parse(attributes) : undefined;

        const txResult = await withStaffTransaction(staffId, async (tx) => {
            const [oldProduct] = await tx.select().from(products).where(eq(products.id, id));
            if (!oldProduct) return { notFound: true as const };

            const oldImageUrls: string[] = Array.isArray(oldProduct.images) ? oldProduct.images : [];
            const requestedExistingUrls: string[] = existingImages ? JSON.parse(existingImages) : [];

            // 1. Cleanup orphaned images in bucket
            const urlsToDelete = oldImageUrls.filter(url => !requestedExistingUrls.includes(url));
            if (urlsToDelete.length > 0) {
                const pathsToDelete = urlsToDelete.map(url => {
                    const urlObj = new URL(url);
                    const segments = urlObj.pathname.split('/products/');
                    return segments.length > 1 ? segments[1] : null;
                }).filter(Boolean) as string[];

                if (pathsToDelete.length > 0) {
                    await supabase.storage.from('products').remove(pathsToDelete);
                }
            }

            // 2. Upload new files
            const files = req.files as Express.Multer.File[];
            const newImageUrls = files && files.length > 0 
                ? await Promise.all(files.map(f => processImage(f.buffer, f.originalname, id)))
                : [];

            // 3. Stitch order
            // The frontend sends `existingImages` array which may contain literal string "NEW" placeholders
            // where the new files should be injected.
            let fileIndex = 0;
            const finalImageOrder = requestedExistingUrls.map(urlOrMarker => {
                if (urlOrMarker === 'NEW_IMAGE_MARKER' && fileIndex < newImageUrls.length) {
                    return newImageUrls[fileIndex++];
                }
                return urlOrMarker;
            }).filter(url => url !== 'NEW_IMAGE_MARKER');

            // Append any leftover new images if markers were fewer than files
            while (fileIndex < newImageUrls.length) {
                finalImageOrder.push(newImageUrls[fileIndex++]);
            }

            const updatePayload: any = { ...productData };
            if (safeDescription !== undefined) updatePayload.description = safeDescription;
            if (parsedAttributes !== undefined) {
                const targetCategoryId = productData.categoryId !== undefined ? productData.categoryId : oldProduct.categoryId;
                const canonicalAttributes = await canonicalizeProductAttributes(parsedAttributes, targetCategoryId);
                updatePayload.attributes = canonicalAttributes;
            }
            updatePayload.images = finalImageOrder;

            const [updatedProduct] = await tx.update(products).set(updatePayload).where(eq(products.id, id)).returning();
            return { notFound: false as const, product: updatedProduct };
        });

        if (txResult.notFound) {
            return res.status(404).json({ error: 'Product not found' });
        }

        await bumpCatalogVersion();
        triggerFrontendRevalidation(['categories', 'products', 'catalog']).catch(console.error);

        return res.json(txResult.product);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors });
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

        const id = String(req.params.id);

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
            const pathsToDelete = txResult.oldImages.map((url: string) => {
                const urlObj = new URL(url);
                const segments = urlObj.pathname.split('/products/');
                return segments.length > 1 ? segments[1] : null;
            }).filter(Boolean) as string[];

            if (pathsToDelete.length > 0) {
                await supabase.storage.from('products').remove(pathsToDelete);
            }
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

        const page = parseInt(req.query.page as string) || 1;
        const limit = parseInt(req.query.limit as string) || 10;
        const search = req.query.search as string || '';
        const sort = req.query.sort as string || 'createdAt';
        const order = req.query.order as string || 'desc';
        
        const offset = (page - 1) * limit;

        // Base conditions: only fetch active products
        const conditions = [eq(products.isActive, true)];

        if (search.trim()) {
            // Apply Postgres Full-Text Search
            const formattedQuery = search.trim().split(/\s+/).join(' & ');
            conditions.push(sql`to_tsvector('english', ${products.name} || ' ' || coalesce(${products.description}, '')) @@ to_tsquery('english', ${formattedQuery})`);
        }

        const whereClause = and(...conditions);

        let sortColumn = products.createdAt;
        if (sort === 'price') sortColumn = products.price;
        else if (sort === 'name') sortColumn = products.name;
        else if (sort === 'stockQuantity') sortColumn = products.stockQuantity;

        const orderFn = order === 'asc' ? asc : desc;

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
            .orderBy(orderFn(sortColumn))
            .limit(limit)
            .offset(offset);

            const [totalCountResult] = await tx.select({ count: sql<number>`cast(count(*) as integer)` })
                .from(products)
                .where(whereClause);

            return {
                paginatedProducts: rows,
                total: totalCountResult?.count || 0,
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

        const id = String(req.params.id);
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

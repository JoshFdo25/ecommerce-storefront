import { Request, Response } from 'express';
import { db } from '../db';
import { categories, products } from '../db/schema';
import { eq } from 'drizzle-orm';
import { createClient } from '@supabase/supabase-js';
import sharp from 'sharp';
import DOMPurify from 'isomorphic-dompurify';
import { z } from 'zod';
import { withUserTransaction } from '../db/utils';
const supabaseUrl = process.env.SUPABASE_URL!;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY!;
const supabase = createClient(supabaseUrl, supabaseKey);

// --- Category CRUD ---

const CategorySchema = z.object({
    name: z.string().min(1),
    slug: z.string().min(1),
    parentId: z.string().uuid().optional().nullable(),
});

export const createCategory = async (req: Request, res: Response) => {
    try {
        const validatedData = CategorySchema.parse(req.body);
        const [category] = await db.insert(categories).values(validatedData).returning();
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
        const { id } = req.params;
        const validatedData = CategorySchema.partial().parse(req.body);
        
        const [category] = await db.update(categories)
            .set(validatedData)
            .where(eq(categories.id, id))
            .returning();
            
        if (!category) return res.status(404).json({ error: 'Category not found' });
        return res.json(category);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors });
        console.error('Update category error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteCategory = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;

        // 1. FK Safety Check
        const linkedProducts = await db.select().from(products).where(eq(products.categoryId, id)).limit(1);
        if (linkedProducts.length > 0) {
            return res.status(400).json({ 
                error: "Cannot delete category: Please reassign or delete the products linked to this category first." 
            });
        }

        // 2. Fetch category to delete its image if any
        const [category] = await db.select().from(categories).where(eq(categories.id, id));
        if (!category) return res.status(404).json({ error: 'Category not found' });

        if (category.imageUrl) {
            const urlObj = new URL(category.imageUrl);
            const pathSegments = urlObj.pathname.split('/categories/');
            const oldPath = pathSegments.length > 1 ? pathSegments[1] : null;
            if (oldPath) {
                await supabase.storage.from('categories').remove([oldPath]);
            }
        }

        await db.delete(categories).where(eq(categories.id, id));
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
        const validatedData = ProductSchema.parse(req.body);
        const { existingImages, attributes, description, ...productData } = validatedData;
        const userId = (req as any).user.id;

        // XSS sanitization
        const safeDescription = description ? DOMPurify.sanitize(description) : null;
        const parsedAttributes = attributes ? JSON.parse(attributes) : null;

        const result = await withUserTransaction(userId, async (tx) => {
            const [newProduct] = await tx.insert(products).values({
                ...productData,
                description: safeDescription,
                attributes: parsedAttributes,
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
        const { id } = req.params;
        const validatedData = ProductSchema.partial().parse(req.body);
        const { existingImages, attributes, description, ...productData } = validatedData;
        const userId = (req as any).user.id;

        const safeDescription = description ? DOMPurify.sanitize(description) : undefined;
        const parsedAttributes = attributes ? JSON.parse(attributes) : undefined;

        const result = await withUserTransaction(userId, async (tx) => {
            const [oldProduct] = await tx.select().from(products).where(eq(products.id, id));
            if (!oldProduct) return res.status(404).json({ error: 'Product not found' });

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
            if (parsedAttributes !== undefined) updatePayload.attributes = parsedAttributes;
            updatePayload.images = finalImageOrder;

            const [updatedProduct] = await tx.update(products).set(updatePayload).where(eq(products.id, id)).returning();
            return updatedProduct;
        });



        return res.json(result);
    } catch (error: any) {
        if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors });
        console.error('Update product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const deleteProduct = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const userId = (req as any).user.id;

        await withUserTransaction(userId, async (tx) => {
            const [oldProduct] = await tx.select().from(products).where(eq(products.id, id));
            if (!oldProduct) return res.status(404).json({ error: 'Product not found' });

            // Explicitly command Supabase Storage to cleanup
            if (Array.isArray(oldProduct.images) && oldProduct.images.length > 0) {
                const pathsToDelete = oldProduct.images.map((url: string) => {
                    const urlObj = new URL(url);
                    const segments = urlObj.pathname.split('/products/');
                    return segments.length > 1 ? segments[1] : null;
                }).filter(Boolean) as string[];

                if (pathsToDelete.length > 0) {
                    await supabase.storage.from('products').remove(pathsToDelete);
                }
            }

            // Soft delete
            await tx.update(products).set({ isActive: false, images: [] }).where(eq(products.id, id));
            return true;
        });



        return res.json({ message: 'Product soft-deleted and images cleaned up' });
    } catch (error) {
        console.error('Delete product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getAdminProducts = async (req: Request, res: Response) => {
    try {
        const allProducts = await db.select({
            id: products.id,
            name: products.name,
            slug: products.slug,
            price: products.price,
            stockQuantity: products.stockQuantity,
            images: products.images,
            categoryId: products.categoryId,
            isActive: products.isActive
        }).from(products).where(eq(products.isActive, true));

        return res.json({ products: allProducts });
    } catch (error) {
        console.error('Get admin products error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

export const getAdminProductById = async (req: Request, res: Response) => {
    try {
        const { id } = req.params;
        const [product] = await db.select().from(products).where(eq(products.id, id));
        
        if (!product) {
            return res.status(404).json({ error: 'Product not found' });
        }
        
        return res.json(product);
    } catch (error) {
        console.error('Get admin product error:', error);
        return res.status(500).json({ error: 'Internal Server Error' });
    }
};

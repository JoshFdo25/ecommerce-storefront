import { Request, Response, NextFunction } from 'express';
import { db } from '../db';
import { products, categories } from '../db/schema';
import { eq, sql, and, desc, asc } from 'drizzle-orm';
import Redis from 'ioredis';

const redis = new Redis(process.env.UPSTASH_REDIS_URL || process.env.REDIS_URL || '');

// Upstash Redis Rate Limiter Middleware (30 req / min)
export const searchRateLimiter = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        const key = `ratelimit:search:${ip}`;
        
        const currentRequests = await redis.incr(key);
        if (currentRequests === 1) {
            await redis.expire(key, 60); // 60 seconds window
        }

        if (currentRequests > 30) {
            return res.status(429).json({ error: 'Too many requests, please try again later.' });
        }
        
        next();
    } catch (error) {
        console.error('Rate Limiter Error:', error);
        next(); // Fail open if redis is down
    }
};

export const searchProducts = async (req: Request, res: Response) => {
    try {
        const { q, limit, cursor, categoryId, categorySlug, minPrice, maxPrice, attributes } = req.query as any;

        const limitNum = Math.min(Number(limit) || 20, 50); // Hard limit 50

        // 1. Input Normalization for Redis Cache
        const normalizedQ = q ? String(q).toLowerCase().trim() : '';
        let normalizedAttributes = '';
        if (attributes) {
            try {
                const parsedAttr = typeof attributes === 'string' ? JSON.parse(attributes) : attributes;
                // Sort keys alphabetically
                const sortedKeys = Object.keys(parsedAttr).sort();
                const sortedAttr: Record<string, any> = {};
                for (const k of sortedKeys) {
                    sortedAttr[k] = parsedAttr[k];
                }
                normalizedAttributes = JSON.stringify(sortedAttr);
            } catch (e) {}
        }

        const cacheKey = `search:q=${normalizedQ}:cat=${categoryId || ''}:slug=${categorySlug || ''}:min=${minPrice || ''}:max=${maxPrice || ''}:attr=${normalizedAttributes}:limit=${limitNum}:cursor=${cursor || ''}`;

        // 2. Check Redis Cache
        const cachedRes = await redis.get(cacheKey);
        if (cachedRes) {
            return res.json(JSON.parse(cachedRes));
        }

        // 3. Query Branching & Drizzle Logic
        const filters = [eq(products.isActive, true)];

        if (categoryId) {
            filters.push(eq(products.categoryId, categoryId));
        }
        if (categorySlug) {
            filters.push(eq(categories.slug, categorySlug));
        }
        if (minPrice !== undefined && minPrice !== '') {
            filters.push(sql`${products.price} >= ${Number(minPrice)}`);
        }
        if (maxPrice !== undefined && maxPrice !== '') {
            filters.push(sql`${products.price} <= ${Number(maxPrice)}`);
        }
        if (normalizedAttributes) {
            filters.push(sql`${products.attributes} @> ${normalizedAttributes}::jsonb`);
        }

        // Keyset Pagination cursor decoding (format: sortVal_id)
        let cursorSortVal: any = null;
        let cursorId: string | null = null;
        if (cursor) {
            const parts = cursor.split('_');
            if (parts.length === 2) {
                cursorSortVal = parts[0];
                cursorId = parts[1];
            }
        }

        let queryBase = db.select({
            id: products.id,
            name: products.name,
            slug: products.slug,
            description: products.description,
            price: products.price,
            stockQuantity: products.stockQuantity,
            attributes: products.attributes,
            images: products.images,
            categoryId: products.categoryId,
            categoryName: categories.name,
            categorySlug: categories.slug,
            createdAt: products.createdAt,
            tsRank: normalizedQ ? sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${normalizedQ}))`.as('tsRank') : sql`0`.as('tsRank')
        })
        .from(products)
        .leftJoin(categories, eq(products.categoryId, categories.id));

        if (normalizedQ) {
            // FTS and Trigram matching
            await db.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', '0.25', true)`);
            
            filters.push(sql`(${products.searchVector} @@ websearch_to_tsquery('english', ${normalizedQ}) OR ${products.name} % ${normalizedQ})`);
            
            if (cursorSortVal !== null && cursorId !== null) {
                filters.push(sql`(ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${normalizedQ})), ${products.id}) < (${Number(cursorSortVal)}, ${cursorId})`);
            }
            
            queryBase = queryBase.where(and(...filters))
                                 .orderBy(desc(sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${normalizedQ}))`), desc(products.id));
        } else {
            // No search term, just list/filter
            if (cursorSortVal !== null && cursorId !== null) {
                filters.push(sql`(${products.createdAt}, ${products.id}) < (${new Date(cursorSortVal).toISOString()}, ${cursorId})`);
            }
            
            queryBase = queryBase.where(and(...filters))
                                 .orderBy(desc(products.createdAt), desc(products.id));
        }

        queryBase = queryBase.limit(limitNum);

        const results = await queryBase;

        // Generate next cursor
        let nextCursor = null;
        if (results.length === limitNum) {
            const lastItem = results[results.length - 1];
            if (normalizedQ) {
                nextCursor = `${lastItem.tsRank}_${lastItem.id}`;
            } else {
                const dateVal = lastItem.createdAt ? new Date(lastItem.createdAt).toISOString() : new Date().toISOString();
                nextCursor = `${dateVal}_${lastItem.id}`;
            }
        }
        
        const responseData = {
            hits: results,
            nextCursor,
            estimatedTotalHits: 0 // Cannot easily get accurate count with keyset pagination without a separate count query
        };

        await redis.set(cacheKey, JSON.stringify(responseData), 'EX', 60);

        return res.json(responseData);
    } catch (error: any) {
        console.error('Search API Error:', error);
        return res.status(500).json({ error: 'Failed to execute search query', details: error.message });
    }
};

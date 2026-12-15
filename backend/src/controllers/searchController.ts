import { Request, Response, NextFunction } from 'express';
import { db } from '../db';
import { products, categories } from '../db/schema';
import { eq, sql, and, desc, asc, inArray } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { getCatalogVersion } from '../lib/cache';
import { computeCanonicalFacets } from '../utils/attributeUtils';

// Atomic fixed-window rate limiter + piggybacked catalog_version read in a single TLS round-trip.
// Sets EXPIRE only when the window key is first created (or missing TTL), avoiding sliding-window resets.
const SEARCH_RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
    redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
else
    local ttl = redis.call("TTL", KEYS[1])
    if ttl < 0 then
        redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
    end
end
local version = redis.call("GET", KEYS[2])
if not version then
    version = "1"
end
return { current, version }
`;

// Upstash Redis Rate Limiter Middleware (150 req / min, fixed window) with piggybacked catalog_version lookup
export const searchRateLimiter = async (req: Request, res: Response, next: NextFunction) => {
    try {
        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        const key = `ratelimit:search:${ip}`;

        const result = (await redisClient.eval(
            SEARCH_RATE_LIMIT_LUA,
            2,
            key,
            'catalog_version',
            '60'
        )) as [number, string];

        const currentRequests = Number(result?.[0]) || 1;
        const catalogVersion = String(result?.[1] || '1');

        // Attach global version to request for searchProducts controller
        (req as any).catalogVersion = catalogVersion;

        if (currentRequests > 150) {
            return res.status(429).json({ error: 'Too many requests, please try again later.' });
        }

        next();
    } catch (error) {
        console.error('Rate Limiter Error:', error);
        (req as any).catalogVersion = '1';
        next(); // Fail open if redis is down
    }
};

export const searchProducts = async (req: Request, res: Response) => {
    try {
        const { q, limit, page, categoryId, categorySlug, subcategorySlug, minPrice, maxPrice, attributes, sort } = req.query as any;

        const limitNum = Math.min(Number(limit) || 20, 50); // Hard limit 50
        const pageNum = Math.max(Number(page) || 1, 1);
        const offsetNum = (pageNum - 1) * limitNum;

        // 1. Input Normalization & Security Validation
        const normalizedQ = q ? String(q).toLowerCase().trim() : '';
        
        // Security: Prevent database DoS from expensive 1-2 character FTS/Trigram queries
        if (normalizedQ.length > 0 && normalizedQ.length < 3) {
            return res.json({ hits: [], totalHits: 0, totalPages: 0, currentPage: pageNum, facets: {} });
        }

        let normalizedAttributes = '';
        if (attributes) {
            try {
                const parsedAttr = typeof attributes === 'string' ? JSON.parse(attributes) : attributes;
                // We'll build the dynamic attribute filters in the query branching section
                // But we can normalize it for the cache key
                const sortedKeys = Object.keys(parsedAttr).sort();
                const sortedAttr: Record<string, any> = {};
                for (const k of sortedKeys) {
                    sortedAttr[k] = parsedAttr[k];
                }
                normalizedAttributes = JSON.stringify(sortedAttr);
            } catch (e) {}
        }

        // Consume piggybacked catalog_version from rate limiter middleware (0ms extra network time)
        const catalogVersion = (req as any).catalogVersion || (await getCatalogVersion());
        const cacheKey = `search:v${catalogVersion}:q=${normalizedQ}:cat=${categoryId || ''}:slug=${categorySlug || ''}:sub=${subcategorySlug || ''}:min=${minPrice || ''}:max=${maxPrice || ''}:attr=${normalizedAttributes}:sort=${sort || ''}:limit=${limitNum}:page=${pageNum}`;

        // 2. Check Redis Cache
        const cachedRes = await redisClient.get(cacheKey);
        if (cachedRes) {
            return res.json(JSON.parse(cachedRes));
        }

        // 3. Resolve Category and Subcategories for Rollup & Hierarchy Metadata
        let currentCategoryMetadata: any = null;
        let targetCategoryIds: string[] = [];
        let subcategoryTarget: any = null;

        if (categoryId || categorySlug) {
            try {
                const allCategories = await db.select({
                    id: categories.id,
                    name: categories.name,
                    slug: categories.slug,
                    parentId: categories.parentId,
                }).from(categories);

                const target = allCategories.find(c => 
                    (categoryId && c.id === categoryId) || 
                    (categorySlug && c.slug === categorySlug)
                );

                if (target) {
                    const parent = target.parentId 
                        ? allCategories.find(c => c.id === target.parentId) 
                        : null;

                    const directChildren = allCategories.filter(c => c.parentId === target.id);

                    // Collect target ID and all descendant subcategory IDs (BFS queue)
                    const collectedIds = new Set<string>([target.id]);
                    const queue = [target.id];
                    while (queue.length > 0) {
                        const currentId = queue.shift()!;
                        allCategories
                            .filter(c => c.parentId === currentId)
                            .forEach(c => {
                                if (!collectedIds.has(c.id)) {
                                    collectedIds.add(c.id);
                                    queue.push(c.id);
                                }
                            });
                    }

                    targetCategoryIds = Array.from(collectedIds);

                    if (subcategorySlug) {
                        subcategoryTarget = allCategories.find(c => c.slug === subcategorySlug);
                    }

                    currentCategoryMetadata = {
                        id: target.id,
                        name: target.name,
                        slug: target.slug,
                        parentId: parent?.id || null,
                        parentName: parent?.name || null,
                        parentSlug: parent?.slug || null,
                        subcategories: directChildren.map(ch => ({
                            id: ch.id,
                            name: ch.name,
                            slug: ch.slug,
                        })),
                    };
                }
            } catch (err) {
                console.error('Error resolving category hierarchy:', err);
            }
        }

        // 4. Query Branching & Drizzle Logic
        const filters = [eq(products.isActive, true)];

        if (subcategoryTarget) {
            filters.push(eq(products.categoryId, subcategoryTarget.id));
        } else if (targetCategoryIds.length === 1) {
            filters.push(eq(products.categoryId, targetCategoryIds[0]));
        } else if (targetCategoryIds.length > 1) {
            filters.push(inArray(products.categoryId, targetCategoryIds));
        } else if (categoryId) {
            filters.push(eq(products.categoryId, categoryId));
        } else if (categorySlug) {
            filters.push(eq(categories.slug, categorySlug));
        }
        if (minPrice !== undefined && minPrice !== '') {
            filters.push(sql`${products.price} >= ${Math.round(Number(minPrice) * 100)}`);
        }
        if (maxPrice !== undefined && maxPrice !== '') {
            filters.push(sql`${products.price} <= ${Math.round(Number(maxPrice) * 100)}`);
        }
        if (normalizedAttributes) {
            try {
                const parsedAttr = JSON.parse(normalizedAttributes);
                for (const [key, val] of Object.entries(parsedAttr)) {
                    const valArray = Array.isArray(val) ? val : [val];
                    if (valArray.length > 0) {
                        const lowerKey = key.toLowerCase();
                        const orConditions = valArray.map(v => {
                            const lowerV = String(v).toLowerCase();
                            return sql`(
                                EXISTS (
                                    SELECT 1 FROM jsonb_array_elements_text(
                                        CASE 
                                            WHEN jsonb_typeof(${products.attributes}->${key}) = 'array' 
                                            THEN ${products.attributes}->${key} 
                                            ELSE '[]'::jsonb 
                                        END
                                    ) AS elem WHERE lower(elem) = ${lowerV}
                                ) 
                                OR lower(${products.attributes}->>${key}) = ${lowerV}
                                OR EXISTS (
                                    SELECT 1 
                                    FROM jsonb_each(${products.attributes}) AS kv(k, val)
                                    WHERE lower(k) = ${lowerKey}
                                      AND (
                                          (jsonb_typeof(val) = 'array' AND EXISTS (
                                              SELECT 1 FROM jsonb_array_elements_text(val) AS elem WHERE lower(elem) = ${lowerV}
                                          ))
                                          OR lower(val #>> '{}') = ${lowerV}
                                      )
                                )
                            )`;
                        });
                        filters.push(sql`(${sql.join(orConditions, sql` OR `)})`);
                    }
                }
            } catch (e) {}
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

        if (normalizedQ && !sort) {
            // FTS and Trigram matching (Default sorting by relevance)
            await db.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', '0.25', true)`);
            
            filters.push(sql`(${products.searchVector} @@ websearch_to_tsquery('english', ${normalizedQ}) OR ${products.name} % ${normalizedQ} OR ${products.name} ILIKE ${'%' + normalizedQ + '%'})`);
            
            queryBase = queryBase.where(and(...filters))
                                 .orderBy(desc(sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${normalizedQ}))`), desc(products.id));
        } else {
            if (normalizedQ) {
                await db.execute(sql`SELECT set_config('pg_trgm.similarity_threshold', '0.25', true)`);
                filters.push(sql`(${products.searchVector} @@ websearch_to_tsquery('english', ${normalizedQ}) OR ${products.name} % ${normalizedQ} OR ${products.name} ILIKE ${'%' + normalizedQ + '%'})`);
            }

            if (sort === 'price_asc') {
                queryBase = queryBase.where(and(...filters)).orderBy(asc(products.price), asc(products.id));
            } else if (sort === 'price_desc') {
                queryBase = queryBase.where(and(...filters)).orderBy(desc(products.price), desc(products.id));
            } else {
                // Default sorting by newest
                queryBase = queryBase.where(and(...filters)).orderBy(desc(products.createdAt), desc(products.id));
            }
        }

        // Count total hits query
        const countQuery = db.select({ count: sql<number>`count(*)` })
            .from(products)
            .leftJoin(categories, eq(products.categoryId, categories.id))
            .where(and(...filters));

        // Facets query (ignoring current attribute filters)
        const facetFilters = [eq(products.isActive, true)];
        if (subcategoryTarget) {
            facetFilters.push(eq(products.categoryId, subcategoryTarget.id));
        } else if (targetCategoryIds.length === 1) {
            facetFilters.push(eq(products.categoryId, targetCategoryIds[0]));
        } else if (targetCategoryIds.length > 1) {
            facetFilters.push(inArray(products.categoryId, targetCategoryIds));
        } else if (categoryId) {
            facetFilters.push(eq(products.categoryId, categoryId));
        } else if (categorySlug) {
            facetFilters.push(eq(categories.slug, categorySlug));
        }
        if (normalizedQ) {
            facetFilters.push(sql`(${products.searchVector} @@ websearch_to_tsquery('english', ${normalizedQ}) OR ${products.name} % ${normalizedQ} OR ${products.name} ILIKE ${'%' + normalizedQ + '%'})`);
        }

        const facetQuery = db.select({
            attributes: products.attributes,
            categoryId: categories.id,
            categoryName: categories.name,
            categorySlug: categories.slug,
            attributeTemplate: categories.attributeTemplate
        })
        .from(products)
        .leftJoin(categories, eq(products.categoryId, categories.id))
        .where(and(...facetFilters));

        // When searching with keyword and a category is active, query all categories matching the search term
        // Or when a subcategory is selected on a parent category page, query all sibling subcategories under the parent
        let categoryFacetsQuery: any = null;
        if (normalizedQ && (categoryId || categorySlug)) {
            const catFilters = [eq(products.isActive, true)];
            catFilters.push(sql`(${products.searchVector} @@ websearch_to_tsquery('english', ${normalizedQ}) OR ${products.name} % ${normalizedQ} OR ${products.name} ILIKE ${'%' + normalizedQ + '%'})`);
            categoryFacetsQuery = db.select({
                categoryId: categories.id,
                categoryName: categories.name,
                categorySlug: categories.slug,
                count: sql<number>`count(*)`
            })
            .from(products)
            .innerJoin(categories, eq(products.categoryId, categories.id))
            .where(and(...catFilters))
            .groupBy(categories.id, categories.name, categories.slug);
        } else if (subcategoryTarget && targetCategoryIds.length > 1) {
            const catFilters = [eq(products.isActive, true), inArray(products.categoryId, targetCategoryIds)];
            categoryFacetsQuery = db.select({
                categoryId: categories.id,
                categoryName: categories.name,
                categorySlug: categories.slug,
                count: sql<number>`count(*)`
            })
            .from(products)
            .innerJoin(categories, eq(products.categoryId, categories.id))
            .where(and(...catFilters))
            .groupBy(categories.id, categories.name, categories.slug);
        }

        // Dynamic Price Bounds Query (ignoring user minPrice/maxPrice filters so the slider spans the full range)
        const priceBoundsQuery = db.select({
            minPrice: sql<number>`min(${products.price})`,
            maxPrice: sql<number>`max(${products.price})`
        })
        .from(products)
        .leftJoin(categories, eq(products.categoryId, categories.id))
        .where(and(...facetFilters));

        queryBase = queryBase.limit(limitNum).offset(offsetNum);

        // Execute all database queries CONCURRENTLY via Promise.all
        const [countResult, results, facetRows, categoryFacetRows, priceBoundsResult] = await Promise.all([
            countQuery,
            queryBase,
            facetQuery,
            categoryFacetsQuery || Promise.resolve(null),
            priceBoundsQuery
        ]);

        const totalHits = Number(countResult[0]?.count || 0);
        const totalPages = Math.ceil(totalHits / limitNum);

        // Compute Dynamic Price Range (converted from cents to whole dollars)
        let priceRange: { min: number; max: number } | undefined = undefined;
        if (priceBoundsResult && priceBoundsResult[0] && priceBoundsResult[0].minPrice != null && priceBoundsResult[0].maxPrice != null) {
            const rawMin = Number(priceBoundsResult[0].minPrice);
            const rawMax = Number(priceBoundsResult[0].maxPrice);
            priceRange = {
                min: Math.floor(rawMin / 100),
                max: Math.ceil(rawMax / 100)
            };
        }
        
        // Compute Facets with canonical casing and quality weighting
        const categoryTemplates = facetRows.map((r: any) => r.attributeTemplate).filter(Boolean);
        const facets = computeCanonicalFacets(facetRows, categoryTemplates);
        let categoryFacets: any[] = [];

            // Compute Category Facets
            if (categoryFacetRows && Array.isArray(categoryFacetRows)) {
                categoryFacets = categoryFacetRows.map((r: any) => ({
                    id: r.categoryId,
                    name: r.categoryName,
                    slug: r.categorySlug,
                    count: Number(r.count || 0)
                })).sort((a: any, b: any) => b.count - a.count);
            } else {
                const categoryMap = new Map<string, { id: string, name: string, slug: string, count: number }>();
                facetRows.forEach(row => {
                    if (row.categoryId && row.categoryName && row.categorySlug) {
                        const existing = categoryMap.get(row.categoryId) || { 
                            id: row.categoryId, 
                            name: row.categoryName, 
                            slug: row.categorySlug, 
                            count: 0 
                        };
                        existing.count += 1;
                        categoryMap.set(row.categoryId, existing);
                    }
                });
                categoryFacets = Array.from(categoryMap.values()).sort((a, b) => b.count - a.count);
            }

        const responseData = {
            hits: results,
            totalHits,
            totalPages,
            currentPage: pageNum,
            facets: Object.keys(facets).length > 0 ? facets : undefined,
            categoryFacets: categoryFacets.length > 0 ? categoryFacets : undefined,
            priceRange,
            currentCategory: currentCategoryMetadata || undefined
        };

        await redisClient.set(cacheKey, JSON.stringify(responseData), 'EX', 60);

        return res.json(responseData);
    } catch (error: any) {
        console.error('Search API Error:', error);
        return res.status(500).json({ error: 'Failed to execute search query', details: error.message });
    }
};

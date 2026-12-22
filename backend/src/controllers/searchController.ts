import { Request, Response, NextFunction } from 'express';
import { DB_POOL_MAX, DB_CONNECTION_TIMEOUT_MS } from '../db';
import { withSingleConnection } from '../db/utils';
import { products, categories } from '../db/schema';
import { eq, sql, and, or, desc, asc, inArray, notInArray, isNull } from 'drizzle-orm';
import { redisClient } from '../lib/redis';
import { getCatalogVersion, getCachedCategorySnapshot, type CachedCategorySnapshot } from '../lib/cache';
import { computeCanonicalFacetsFromAggregates, type SqlAttributeFacetRow } from '../utils/attributeUtils';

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

const FACETS_CACHE_TTL_SECONDS = 300; // 5 minutes (instantly invalidated by catalog_version bump)

interface CachedFacetBundle {
    facets?: Record<string, string[]>;
    categoryFacets?: Array<{ id: string; name: string; slug: string; count: number }>;
    priceRange?: { min: number; max: number };
}

// Bulkhead isolation for uncached search DB queries (C1):
// Reserve at least 40% of pg.Pool (minimum 1 slot when DB_POOL_MAX > 1) for checkout,
// auth, cart, and Stripe webhooks so search cache stampedes cannot starve revenue paths.
const MAX_CONCURRENT_SEARCH_DB = Math.max(
    1,
    Math.min(Math.max(1, DB_POOL_MAX - 1), Math.floor(DB_POOL_MAX * 0.6))
);

class SearchPoolBusyError extends Error {
    constructor() {
        super('Search database concurrency budget temporarily saturated');
        this.name = 'SearchPoolBusyError';
    }
}

let activeSearchDbQueries = 0;
const searchDbWaitQueue: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
}> = [];

async function withSearchDbSlot<T>(fn: () => Promise<T>): Promise<T> {
    if (activeSearchDbQueries >= MAX_CONCURRENT_SEARCH_DB) {
        await new Promise<void>((resolve, reject) => {
            const waiter = {
                resolve: () => {
                    clearTimeout(waiter.timer);
                    resolve();
                },
                reject: (err: Error) => {
                    clearTimeout(waiter.timer);
                    reject(err);
                },
                timer: setTimeout(() => {
                    const idx = searchDbWaitQueue.indexOf(waiter);
                    if (idx !== -1) searchDbWaitQueue.splice(idx, 1);
                    reject(new SearchPoolBusyError());
                }, DB_CONNECTION_TIMEOUT_MS),
            };
            waiter.timer.unref();
            searchDbWaitQueue.push(waiter);
        });
    }

    activeSearchDbQueries += 1;
    try {
        return await fn();
    } finally {
        activeSearchDbQueries -= 1;
        const nextWaiter = searchDbWaitQueue.shift();
        if (nextWaiter) {
            nextWaiter.resolve();
        }
    }
}

// Single-flight deduplication map for identical uncached search keys during catalog_version stampedes (C1).
// Stores ONLY public catalog response payloads and always cleans up in `finally`.
const inFlightSearches = new Map<string, Promise<Record<string, any>>>();

/**
 * Builds the GIN-accelerated full-text + trigram keyword predicate (H2).
 * Every branch (`@@` on search_vector_idx; `%`, `<%`, and `ILIKE` for >=3 chars on name_trgm_idx)
 * is natively indexable without needing a session-scoped `set_config` round-trip.
 */
function buildKeywordSearchCondition(normalizedQ: string) {
    return sql`(
        ${products.searchVector} @@ websearch_to_tsquery('english', ${normalizedQ})
        OR ${products.name} % ${normalizedQ}
        OR ${normalizedQ} <% ${products.name}
        OR ${products.name} ILIKE ${'%' + normalizedQ + '%'}
    )`;
}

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
        let parsedAttributesObj: Record<string, any> | null = null;
        if (attributes) {
            try {
                const parsedAttr = typeof attributes === 'string' ? JSON.parse(attributes) : attributes;
                if (parsedAttr && typeof parsedAttr === 'object' && !Array.isArray(parsedAttr)) {
                    const sortedKeys = Object.keys(parsedAttr).sort();
                    const sortedAttr: Record<string, any> = {};
                    for (const k of sortedKeys) {
                        sortedAttr[k] = parsedAttr[k];
                    }
                    parsedAttributesObj = sortedAttr;
                    normalizedAttributes = JSON.stringify(sortedAttr);
                }
            } catch (e) {}
        }

        // Consume piggybacked catalog_version from rate limiter middleware (0ms extra network time)
        const catalogVersion = (req as any).catalogVersion || (await getCatalogVersion());
        const cacheKey = `search:v${catalogVersion}:q=${normalizedQ}:cat=${categoryId || ''}:slug=${categorySlug || ''}:sub=${subcategorySlug || ''}:min=${minPrice || ''}:max=${maxPrice || ''}:attr=${normalizedAttributes}:sort=${sort || ''}:limit=${limitNum}:page=${pageNum}`;
        const facetCacheKey = `search_facets:v${catalogVersion}:q=${normalizedQ}:cat=${categoryId || ''}:slug=${categorySlug || ''}:sub=${subcategorySlug || ''}`;

        // 2. Check Full-Response Redis Cache (fail open if Redis is momentarily unavailable)
        let cachedRes: string | null = null;
        try {
            cachedRes = await redisClient.get(cacheKey);
        } catch (cacheReadErr) {
            console.error('Search cache read failed (falling back to DB):', cacheReadErr);
        }
        if (cachedRes) {
            return res.json(JSON.parse(cachedRes));
        }

        // 3. Coalesce concurrent identical cache misses (prevents catalog_version stampede)
        let pendingSearch = inFlightSearches.get(cacheKey);
        if (!pendingSearch) {
            pendingSearch = (async () => {
                try {
                    // 3a. Load version-cached category snapshot (shared with GET /catalog/categories; 0 DB queries on hit)
                    //     and check the independent facet/price-range Redis cache before touching PostgreSQL (H1).
                    let categoriesLoaded = true;
                    const [categorySnapshot, cachedFacetRaw] = await Promise.all([
                        getCachedCategorySnapshot(catalogVersion).catch((err) => {
                            console.error('Error loading cached categories:', err);
                            categoriesLoaded = false;
                            return { categories: [], inactiveCategoryIds: [] } as CachedCategorySnapshot;
                        }),
                        redisClient.get(facetCacheKey).catch((err) => {
                            console.error('Facet cache read failed (falling back to SQL):', err);
                            return null;
                        }),
                    ]);

                    const allCategories = categorySnapshot.categories;
                    const inactiveCategoryIds = categorySnapshot.inactiveCategoryIds;

                    let cachedFacetBundle: CachedFacetBundle | null = null;
                    if (cachedFacetRaw) {
                        try {
                            cachedFacetBundle = JSON.parse(cachedFacetRaw) as CachedFacetBundle;
                        } catch {
                            cachedFacetBundle = null;
                        }
                    }

                    const categoryById = new Map(allCategories.map((c) => [c.id, c]));

                    // 3b. Resolve Category & Subcategory Hierarchy from cached effectively-active categories (0 DB queries)
                    let currentCategoryMetadata: any = null;
                    let targetCategoryIds: string[] = [];
                    let subcategoryTarget: (typeof allCategories)[number] | null = null;

                    if (categoryId || categorySlug) {
                        const target = allCategories.find((c) =>
                            (categoryId && c.id === categoryId) ||
                            (categorySlug && c.slug === categorySlug)
                        );

                        // Requested category is either unknown or Draft (inactive / inactive parent) -> short-circuit cleanly
                        if (!target && categoriesLoaded) {
                            const notFoundPayload = {
                                hits: [],
                                totalHits: 0,
                                totalPages: 0,
                                currentPage: pageNum,
                                categoryNotFound: true,
                            };
                            try {
                                await redisClient.set(cacheKey, JSON.stringify(notFoundPayload), 'EX', 60);
                            } catch (cacheWriteErr) {
                                console.error('Search cache write failed (returning not-found result):', cacheWriteErr);
                            }
                            return notFoundPayload;
                        }

                        if (target) {
                            const parent = target.parentId
                                ? categoryById.get(target.parentId) || null
                                : null;

                            const directChildren = allCategories.filter((c) => c.parentId === target.id);

                            // Collect target ID and all descendant active subcategory IDs (BFS queue)
                            const collectedIds = new Set<string>([target.id]);
                            const queue = [target.id];
                            while (queue.length > 0) {
                                const currentId = queue.shift()!;
                                allCategories
                                    .filter((c) => c.parentId === currentId)
                                    .forEach((c) => {
                                        if (!collectedIds.has(c.id)) {
                                            collectedIds.add(c.id);
                                            queue.push(c.id);
                                        }
                                    });
                            }

                            targetCategoryIds = Array.from(collectedIds);

                            // Only accept subcategorySlug if it is a genuine active descendant of the current parent
                            if (subcategorySlug) {
                                const candidateSub = allCategories.find((c) => c.slug === subcategorySlug) || null;
                                if (candidateSub && candidateSub.id !== target.id && collectedIds.has(candidateSub.id)) {
                                    subcategoryTarget = candidateSub;
                                }
                            }

                            currentCategoryMetadata = {
                                id: target.id,
                                name: target.name,
                                slug: target.slug,
                                displayOrder: target.displayOrder,
                                parentId: parent?.id || null,
                                parentName: parent?.name || null,
                                parentSlug: parent?.slug || null,
                                subcategories: directChildren.map((ch) => ({
                                    id: ch.id,
                                    name: ch.name,
                                    slug: ch.slug,
                                    displayOrder: ch.displayOrder,
                                })),
                            };
                        }
                    }

                    // 3c. Build Shared Base Filters (used by facets, price bounds, and product listing)
                    const baseFacetFilters: any[] = [eq(products.isActive, true)];
                    const excludeInactiveCategoriesFilter =
                        inactiveCategoryIds.length > 0
                            ? or(isNull(products.categoryId), notInArray(products.categoryId, inactiveCategoryIds))
                            : null;

                    if (subcategoryTarget) {
                        baseFacetFilters.push(eq(products.categoryId, subcategoryTarget.id));
                    } else if (targetCategoryIds.length === 1) {
                        baseFacetFilters.push(eq(products.categoryId, targetCategoryIds[0]!));
                    } else if (targetCategoryIds.length > 1) {
                        baseFacetFilters.push(inArray(products.categoryId, targetCategoryIds));
                    } else {
                        if (categoryId) {
                            baseFacetFilters.push(eq(products.categoryId, categoryId));
                        } else if (categorySlug) {
                            baseFacetFilters.push(eq(categories.slug, categorySlug));
                        }
                        if (excludeInactiveCategoriesFilter) {
                            baseFacetFilters.push(excludeInactiveCategoriesFilter);
                        }
                    }

                    if (normalizedQ) {
                        baseFacetFilters.push(buildKeywordSearchCondition(normalizedQ));
                    }

                    // 3d. Build Narrowing User Filters (price bounds + GIN-indexed `@>` attribute containment — H2)
                    const extraUserFilters: any[] = [];
                    if (minPrice !== undefined && minPrice !== '' && Number.isFinite(Number(minPrice))) {
                        extraUserFilters.push(sql`${products.price} >= ${Math.round(Number(minPrice) * 100)}`);
                    }
                    if (maxPrice !== undefined && maxPrice !== '' && Number.isFinite(Number(maxPrice))) {
                        extraUserFilters.push(sql`${products.price} <= ${Math.round(Number(maxPrice) * 100)}`);
                    }
                    if (parsedAttributesObj) {
                        for (const [key, val] of Object.entries(parsedAttributesObj)) {
                            const lowerKey = key.trim().toLowerCase();
                            if (!lowerKey) continue;
                            const valArray = Array.isArray(val) ? val : [val];
                            const orConditions = valArray
                                .map((v) => (v == null ? '' : String(v).trim().toLowerCase()))
                                .filter(Boolean)
                                .map((lowerV) => {
                                    const containmentPayload = JSON.stringify({ [lowerKey]: [lowerV] });
                                    return sql`${products.attributesNormalized} @> ${containmentPayload}::jsonb`;
                                });

                            if (orConditions.length > 0) {
                                extraUserFilters.push(
                                    orConditions.length === 1
                                        ? orConditions[0]!
                                        : sql`(${sql.join(orConditions, sql` OR `)})`
                                );
                            }
                        }
                    }

                    const filters = [...baseFacetFilters, ...extraUserFilters];

                    // Execute all DB reads sequentially on ONE checked-out pool connection
                    // inside the search concurrency bulkhead (1 connection vs 5x fan-out).
                    const dbPayload = await withSearchDbSlot(() =>
                        withSingleConnection(async (connDb) => {
                            // Query 1: Paginated product hits
                            const orderByClauses =
                                normalizedQ && !sort
                                    ? [
                                        desc(sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${normalizedQ}))`),
                                        desc(products.id),
                                    ]
                                    : sort === 'price_asc'
                                        ? [asc(products.price), asc(products.id)]
                                        : sort === 'price_desc'
                                            ? [desc(products.price), desc(products.id)]
                                            : [desc(products.createdAt), desc(products.id)];

                            const results = await connDb.select({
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
                                tsRank: normalizedQ
                                    ? sql`ts_rank(${products.searchVector}, websearch_to_tsquery('english', ${normalizedQ}))`.as('tsRank')
                                    : sql`0`.as('tsRank')
                            })
                                .from(products)
                                .leftJoin(categories, eq(products.categoryId, categories.id))
                                .where(and(...filters))
                                .orderBy(...orderByClauses)
                                .limit(limitNum)
                                .offset(offsetNum);

                            // FAST PATH: Facets & priceRange already cached in Redis!
                            // Pagination, sort changes, price slider drags, and attribute filter clicks
                            // only run count + paginated hits (skipping facet & price-bounds scans completely).
                            if (cachedFacetBundle) {
                                const countRows = await connDb.select({
                                    count: sql<number>`count(*)::int`,
                                })
                                    .from(products)
                                    .leftJoin(categories, eq(products.categoryId, categories.id))
                                    .where(and(...filters));

                                return {
                                    results,
                                    totalHits: Number(countRows[0]?.count || 0),
                                    computedFacetBundle: null as CachedFacetBundle | null,
                                    rawAttrFacets: null as SqlAttributeFacetRow[] | null,
                                    categoryFacetRows: null as Array<{
                                        categoryId: string;
                                        categoryName: string;
                                        categorySlug: string;
                                        count: number;
                                    }> | null,
                                    priceBounds: null as { minPrice: number | null; maxPrice: number | null } | null,
                                };
                            }

                            // FACET MISS PATH: Compute stats + SQL-aggregated facets + SQL-aggregated category counts
                            // Query 2: Consolidated totalHits + dynamic priceRange in a single table scan
                            const statsResult = extraUserFilters.length === 0
                                ? await connDb.select({
                                    count: sql<number>`count(*)::int`,
                                    minPrice: sql<number | null>`min(${products.price})`,
                                    maxPrice: sql<number | null>`max(${products.price})`,
                                })
                                    .from(products)
                                    .leftJoin(categories, eq(products.categoryId, categories.id))
                                    .where(and(...baseFacetFilters))
                                : await connDb.select({
                                    count: sql<number>`count(*) FILTER (WHERE ${and(...extraUserFilters)})::int`,
                                    minPrice: sql<number | null>`min(${products.price})`,
                                    maxPrice: sql<number | null>`max(${products.price})`,
                                })
                                    .from(products)
                                    .leftJoin(categories, eq(products.categoryId, categories.id))
                                    .where(and(...baseFacetFilters));

                            // Query 3 (H1): Aggregate attribute `(key, value, count)` tuples directly inside PostgreSQL
                            // instead of transferring every product's JSONB attributes into Node.js RAM.
                            const attrFacetExec = await connDb.execute(sql`
                                SELECT
                                    btrim(kv.key) AS attr_key,
                                    btrim(v.txt) AS attr_val,
                                    count(*)::int AS val_count
                                FROM public.products
                                LEFT JOIN public.categories ON products.category_id = categories.id
                                CROSS JOIN LATERAL jsonb_each(
                                    CASE
                                        WHEN jsonb_typeof(products.attributes) = 'object' THEN products.attributes
                                        ELSE '{}'::jsonb
                                    END
                                ) AS kv(key, val)
                                CROSS JOIN LATERAL (
                                    SELECT elem #>> '{}' AS txt
                                    FROM jsonb_array_elements(
                                        CASE
                                            WHEN jsonb_typeof(kv.val) = 'array' THEN kv.val
                                            WHEN jsonb_typeof(kv.val) = 'null' THEN '[]'::jsonb
                                            ELSE jsonb_build_array(kv.val)
                                        END
                                    ) AS elem
                                    WHERE jsonb_typeof(elem) <> 'null'
                                ) AS v
                                WHERE ${and(...baseFacetFilters)}
                                  AND btrim(kv.key) <> ''
                                  AND v.txt IS NOT NULL
                                  AND btrim(v.txt) <> ''
                                GROUP BY btrim(kv.key), btrim(v.txt)
                            `);

                            const rawAttrFacets: SqlAttributeFacetRow[] = (
                                attrFacetExec.rows as Array<{ attr_key: string; attr_val: string; val_count: number }>
                            ).map((r) => ({
                                attrKey: String(r.attr_key),
                                attrVal: String(r.attr_val),
                                count: Number(r.val_count) || 1,
                            }));

                            // Query 4 (H1): Aggregate category facets inside PostgreSQL via GROUP BY
                            let catFacetWhere = baseFacetFilters;
                            if (normalizedQ && (categoryId || categorySlug)) {
                                catFacetWhere = [
                                    eq(products.isActive, true),
                                    buildKeywordSearchCondition(normalizedQ),
                                    ...(excludeInactiveCategoriesFilter ? [excludeInactiveCategoriesFilter] : []),
                                ];
                            } else if (subcategoryTarget && targetCategoryIds.length > 1) {
                                catFacetWhere = [
                                    eq(products.isActive, true),
                                    inArray(products.categoryId, targetCategoryIds),
                                ];
                            }

                            const categoryFacetRows = await connDb.select({
                                categoryId: categories.id,
                                categoryName: categories.name,
                                categorySlug: categories.slug,
                                count: sql<number>`count(*)::int`,
                            })
                                .from(products)
                                .innerJoin(categories, eq(products.categoryId, categories.id))
                                .where(and(...catFacetWhere))
                                .groupBy(categories.id, categories.name, categories.slug);

                            return {
                                results,
                                totalHits: Number(statsResult[0]?.count || 0),
                                computedFacetBundle: null as CachedFacetBundle | null,
                                rawAttrFacets,
                                categoryFacetRows,
                                priceBounds: statsResult[0]
                                    ? {
                                        minPrice: statsResult[0].minPrice != null ? Number(statsResult[0].minPrice) : null,
                                        maxPrice: statsResult[0].maxPrice != null ? Number(statsResult[0].maxPrice) : null,
                                    }
                                    : null,
                            };
                        })
                    );

                    // DB connection & search slot are already released before facet canonicalization & Redis writes
                    const { results, totalHits, rawAttrFacets, categoryFacetRows, priceBounds } = dbPayload;
                    const totalPages = Math.ceil(totalHits / limitNum);

                    let resolvedFacetBundle: CachedFacetBundle;
                    if (cachedFacetBundle) {
                        resolvedFacetBundle = cachedFacetBundle;
                    } else {
                        // Compute Dynamic Price Range (converted from cents to whole dollars)
                        let priceRange: { min: number; max: number } | undefined = undefined;
                        if (priceBounds && priceBounds.minPrice != null && priceBounds.maxPrice != null) {
                            priceRange = {
                                min: Math.floor(priceBounds.minPrice / 100),
                                max: Math.ceil(priceBounds.maxPrice / 100),
                            };
                        }

                        // Resolve attribute templates for matching categories directly from cached categories
                        let templateCategoryIds: string[];
                        if (subcategoryTarget) {
                            templateCategoryIds = [subcategoryTarget.id];
                        } else if (targetCategoryIds.length > 0) {
                            templateCategoryIds = targetCategoryIds;
                        } else {
                            templateCategoryIds = (categoryFacetRows || []).map((r) => r.categoryId);
                        }

                        const categoryTemplates = templateCategoryIds
                            .map((id) => categoryById.get(id)?.attributeTemplate)
                            .filter((t): t is string[] => Array.isArray(t) && t.length > 0);

                        const facets = computeCanonicalFacetsFromAggregates(rawAttrFacets || [], categoryTemplates);

                        const categoryFacets = (categoryFacetRows || [])
                            .map((r) => ({
                                id: r.categoryId,
                                name: r.categoryName,
                                slug: r.categorySlug,
                                count: Number(r.count || 0),
                            }))
                            .sort((a, b) => b.count - a.count);

                        resolvedFacetBundle = {
                            facets: Object.keys(facets).length > 0 ? facets : undefined,
                            categoryFacets: categoryFacets.length > 0 ? categoryFacets : undefined,
                            priceRange,
                        };

                        try {
                            await redisClient.set(
                                facetCacheKey,
                                JSON.stringify(resolvedFacetBundle),
                                'EX',
                                FACETS_CACHE_TTL_SECONDS
                            );
                        } catch (facetWriteErr) {
                            console.error('Facet cache write failed (returning DB result):', facetWriteErr);
                        }
                    }

                    const responseData = {
                        hits: results,
                        totalHits,
                        totalPages,
                        currentPage: pageNum,
                        facets: resolvedFacetBundle.facets,
                        categoryFacets: resolvedFacetBundle.categoryFacets,
                        priceRange: resolvedFacetBundle.priceRange,
                        currentCategory: currentCategoryMetadata || undefined,
                    };

                    try {
                        await redisClient.set(cacheKey, JSON.stringify(responseData), 'EX', 60);
                    } catch (cacheWriteErr) {
                        console.error('Search cache write failed (returning DB result):', cacheWriteErr);
                    }

                    return responseData;
                } finally {
                    inFlightSearches.delete(cacheKey);
                }
            })();

            inFlightSearches.set(cacheKey, pendingSearch);
        }

        const responseData = await pendingSearch;
        return res.json(responseData);
    } catch (error: any) {
        if (error instanceof SearchPoolBusyError) {
            res.setHeader('Retry-After', '1');
            return res.status(503).json({ error: 'Search service is temporarily busy. Please retry in a moment.' });
        }
        console.error('Search API Error:', error);
        return res.status(500).json({ error: 'Failed to execute search query', details: error.message });
    }
};

import { asc, and, eq, sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { db } from '../db';
import * as schema from '../db/schema';
import { categories, products } from '../db/schema';
import { redisClient } from './redis';

export interface CachedCategory {
    id: string;
    name: string;
    slug: string;
    parentId: string | null;
    imageUrl: string | null;
    attributeTemplate: string[] | null;
    productCount: number;
}

const CATEGORIES_CACHE_TTL_SECONDS = 300; // 5 minutes (instantly invalidated by catalog_version bump)
const inFlightCategories = new Map<string, Promise<CachedCategory[]>>();

/**
 * Gets the current global catalog version from Redis.
 */
export const getCatalogVersion = async (): Promise<string> => {
    try {
        const version = await redisClient.get('catalog_version');
        return version || '1';
    } catch (err) {
        console.error('Failed to read catalog_version from Redis:', err);
        return '1';
    }
};

/**
 * Increments the global catalog version in Redis, instantly invalidating all search,
 * category, and facet caches keyed by `catalog_version`.
 */
export const bumpCatalogVersion = async (): Promise<void> => {
    await redisClient.incr('catalog_version');
};

/**
 * Loads all categories with rolled-up active product counts, cached in Redis under
 * `categories:v${catalogVersion}` (TTL 5 min) with single-flight stampede protection (H1).
 * Shared by both `catalogController.getCategories` and `searchController.searchProducts`.
 */
export const getCachedCategories = async (
    providedCatalogVersion?: string,
    connDb?: NodePgDatabase<typeof schema>
): Promise<CachedCategory[]> => {
    const version = providedCatalogVersion || (await getCatalogVersion());
    const cacheKey = `categories:v${version}`;

    // 1. Check Redis cache (fail open if Redis is momentarily unreachable)
    try {
        const cached = await redisClient.get(cacheKey);
        if (cached) {
            return JSON.parse(cached) as CachedCategory[];
        }
    } catch (err) {
        console.error('Categories cache read failed (falling back to DB):', err);
    }

    // 2. Single-flight deduplication across concurrent misses
    let pending = inFlightCategories.get(cacheKey);
    if (!pending) {
        pending = (async () => {
            try {
                const queryDb = connDb ?? db;
                const rows = await queryDb
                    .select({
                        id: categories.id,
                        name: categories.name,
                        slug: categories.slug,
                        parentId: categories.parentId,
                        imageUrl: categories.imageUrl,
                        attributeTemplate: categories.attributeTemplate,
                        directProductCount: sql<number>`cast(count(${products.id}) as integer)`,
                    })
                    .from(categories)
                    .leftJoin(
                        products,
                        and(eq(products.categoryId, categories.id), eq(products.isActive, true))
                    )
                    .groupBy(categories.id)
                    .orderBy(asc(categories.name));

                // Build rolled-up product counts (direct products + all descendant subcategories)
                const childrenMap = new Map<string, string[]>();
                const directCountMap = new Map<string, number>();

                for (const row of rows) {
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

                const result: CachedCategory[] = rows.map(({ directProductCount, attributeTemplate, ...cat }) => ({
                    ...cat,
                    attributeTemplate: Array.isArray(attributeTemplate) ? (attributeTemplate as string[]) : null,
                    productCount: getRolledUpCount(cat.id),
                }));

                try {
                    await redisClient.set(cacheKey, JSON.stringify(result), 'EX', CATEGORIES_CACHE_TTL_SECONDS);
                } catch (err) {
                    console.error('Categories cache write failed (returning DB result):', err);
                }

                return result;
            } finally {
                inFlightCategories.delete(cacheKey);
            }
        })();

        inFlightCategories.set(cacheKey, pending);
    }

    return await pending;
};

/**
 * Triggers Next.js on-demand revalidation for specific cache tags.
 * This should be executed as a fire-and-forget promise (.catch(console.error))
 * to avoid blocking the Express response.
 */
export const triggerFrontendRevalidation = async (tags: string[]): Promise<void> => {
    const secret = process.env.REVALIDATION_SECRET;
    const frontendUrl = process.env.FRONTEND_URL;

    if (!secret || !frontendUrl) {
        console.warn('Skipping Next.js revalidation: REVALIDATION_SECRET or FRONTEND_URL is not set.');
        return;
    }

    try {
        const res = await fetch(`${frontendUrl}/api/revalidate`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${secret}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ tags })
        });

        if (!res.ok) {
            throw new Error(`Failed with status: ${res.status}`);
        }
    } catch (error: any) {
        console.error('Failed to trigger Next.js revalidation:', error.message);
        throw error;
    }
};

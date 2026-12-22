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
    displayOrder: number;
    isActive: boolean;
    directProductCount: number;
    productCount: number;
    subcategoryCount: number;
}

export interface CachedCategorySnapshot {
    /** Effectively active categories (isActive=true and, if child, parent.isActive=true), ordered by (displayOrder ASC, name ASC). */
    categories: CachedCategory[];
    /** Category IDs hidden on the public storefront (isActive=false or parent.isActive=false). */
    inactiveCategoryIds: string[];
}

const CATEGORIES_CACHE_TTL_SECONDS = 300; // 5 minutes (instantly invalidated by catalog_version bump)
const inFlightCategorySnapshots = new Map<string, Promise<CachedCategorySnapshot>>();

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
 * Loads the public category snapshot (effectively-active categories with rolled-up active
 * product counts + inactive category IDs for zero-join search filtering), cached in Redis
 * under `categories_snapshot:v${catalogVersion}` (TTL 5 min) with single-flight protection.
 */
export const getCachedCategorySnapshot = async (
    providedCatalogVersion?: string,
    connDb?: NodePgDatabase<typeof schema>
): Promise<CachedCategorySnapshot> => {
    const version = providedCatalogVersion || (await getCatalogVersion());
    const cacheKey = `categories_snapshot:v${version}`;

    // 1. Check Redis cache (fail open if Redis is momentarily unreachable)
    try {
        const cached = await redisClient.get(cacheKey);
        if (cached) {
            const parsed = JSON.parse(cached) as CachedCategorySnapshot;
            if (Array.isArray(parsed?.categories) && Array.isArray(parsed?.inactiveCategoryIds)) {
                return parsed;
            }
        }
    } catch (err) {
        console.error('Categories snapshot cache read failed (falling back to DB):', err);
    }

    // 2. Single-flight deduplication across concurrent misses
    let pending = inFlightCategorySnapshots.get(cacheKey);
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

                const rowById = new Map(rows.map((r) => [r.id, r]));
                const effectiveActiveIds = new Set<string>();
                const inactiveCategoryIds: string[] = [];

                // Effective visibility: active AND (if child, parent is also active)
                for (const row of rows) {
                    const parentRow = row.parentId ? rowById.get(row.parentId) : undefined;
                    const isEffectivelyActive =
                        Boolean(row.isActive) && (!row.parentId || Boolean(parentRow?.isActive));

                    if (isEffectivelyActive) {
                        effectiveActiveIds.add(row.id);
                    } else {
                        inactiveCategoryIds.push(row.id);
                    }
                }

                // Roll up active product counts strictly across effectively-active children
                // so public department totals always match visible storefront products.
                const activeChildrenMap = new Map<string, string[]>();
                const directCountMap = new Map<string, number>();

                for (const row of rows) {
                    if (!effectiveActiveIds.has(row.id)) continue;
                    directCountMap.set(row.id, Number(row.directProductCount) || 0);
                    if (row.parentId && effectiveActiveIds.has(row.parentId)) {
                        const list = activeChildrenMap.get(row.parentId) || [];
                        list.push(row.id);
                        activeChildrenMap.set(row.parentId, list);
                    }
                }

                const getRolledUpCount = (catId: string, visited = new Set<string>()): number => {
                    if (visited.has(catId)) return 0;
                    visited.add(catId);
                    let total = directCountMap.get(catId) || 0;
                    const childIds = activeChildrenMap.get(catId) || [];
                    for (const childId of childIds) {
                        total += getRolledUpCount(childId, visited);
                    }
                    return total;
                };

                const activeCategories: CachedCategory[] = rows
                    .filter((row) => effectiveActiveIds.has(row.id))
                    .map(({ directProductCount, attributeTemplate, ...cat }) => ({
                        ...cat,
                        displayOrder: Number(cat.displayOrder) || 0,
                        isActive: true,
                        attributeTemplate: Array.isArray(attributeTemplate) ? (attributeTemplate as string[]) : null,
                        directProductCount: Number(directProductCount) || 0,
                        productCount: getRolledUpCount(cat.id),
                        subcategoryCount: (activeChildrenMap.get(cat.id) || []).length,
                    }));

                const snapshot: CachedCategorySnapshot = {
                    categories: activeCategories,
                    inactiveCategoryIds,
                };

                try {
                    await redisClient.set(cacheKey, JSON.stringify(snapshot), 'EX', CATEGORIES_CACHE_TTL_SECONDS);
                } catch (err) {
                    console.error('Categories snapshot cache write failed (returning DB result):', err);
                }

                return snapshot;
            } finally {
                inFlightCategorySnapshots.delete(cacheKey);
            }
        })();

        inFlightCategorySnapshots.set(cacheKey, pending);
    }

    return await pending;
};

/**
 * Loads all effectively-active categories with rolled-up active product counts,
 * backed by `getCachedCategorySnapshot`.
 */
export const getCachedCategories = async (
    providedCatalogVersion?: string,
    connDb?: NodePgDatabase<typeof schema>
): Promise<CachedCategory[]> => {
    const snapshot = await getCachedCategorySnapshot(providedCatalogVersion, connDb);
    return snapshot.categories;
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

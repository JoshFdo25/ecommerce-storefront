import Redis from 'ioredis';

const redis = new Redis(process.env.UPSTASH_REDIS_URL || process.env.REDIS_URL || '');

/**
 * Gets the current global catalog version from Redis.
 */
export const getCatalogVersion = async (): Promise<string> => {
    const version = await redis.get('catalog_version');
    return version || '1';
};

/**
 * Increments the global catalog version in Redis, instantly invalidating all search caches.
 */
export const bumpCatalogVersion = async (): Promise<void> => {
    await redis.incr('catalog_version');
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

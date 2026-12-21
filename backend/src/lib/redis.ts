import Redis from 'ioredis';
import crypto from 'crypto';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env.local') });

const redisUrl = process.env.UPSTASH_REDIS_URL || process.env.REDIS_URL;

if (!redisUrl) {
    throw new Error('REDIS_URL or UPSTASH_REDIS_URL is not defined in environment variables');
}

// Initialize Redis Client (supports both local Redis and Upstash Redis)
export const redisClient = new Redis(redisUrl, {
    maxRetriesPerRequest: 3,
    enableAutoPipelining: true,
    keepAlive: 10000,
});

redisClient.on('error', (err) => {
    console.error('Redis connection error:', err);
});

redisClient.on('connect', () => {
    console.log('Connected to Redis successfully');
});

const RELEASE_LOCK_LUA = `
if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
else
    return 0
end
`;

export type RedisLockResult =
    | { acquired: true; token: string }
    | { acquired: false; reason: 'locked' }
    | { acquired: false; reason: 'unavailable'; error: unknown };

/**
 * Acquires a short-lived distributed Redis mutex using `SET key token EX ttl NX`.
 * Returns a discriminated union so callers can distinguish lock contention (`locked`)
 * from Redis connectivity failures (`unavailable`).
 */
export async function acquireRedisLock(key: string, ttlSeconds: number): Promise<RedisLockResult> {
    const token = crypto.randomBytes(16).toString('hex');
    try {
        const result = await redisClient.set(key, token, 'EX', ttlSeconds, 'NX');
        if (result === 'OK') {
            return { acquired: true, token };
        }
        return { acquired: false, reason: 'locked' };
    } catch (error) {
        return { acquired: false, reason: 'unavailable', error };
    }
}

/**
 * Releases a distributed Redis mutex using compare-and-delete Lua so a slow caller
 * can never accidentally unlock a mutex subsequently acquired by another request.
 */
export async function releaseRedisLock(key: string, token: string): Promise<void> {
    try {
        await redisClient.eval(RELEASE_LOCK_LUA, 1, key, token);
    } catch (error: any) {
        console.warn('[Redis] Failed to release distributed lock:', {
            key,
            message: error?.message || String(error),
        });
    }
}

let redisClosed = false;

/**
 * Gracefully closes the shared Redis connection during process shutdown (Final L2).
 * Falls back to `disconnect()` if `quit()` fails or the socket is degraded.
 */
export async function closeRedisClient(): Promise<void> {
    if (redisClosed) return;
    redisClosed = true;
    if (redisClient.status === 'end') return;
    try {
        await redisClient.quit();
    } catch {
        redisClient.disconnect();
    }
}

import Redis from 'ioredis';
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

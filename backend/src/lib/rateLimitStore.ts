import type { ClientRateLimitInfo, IncrementResponse, Options, Store } from 'express-rate-limit';
import { redisClient } from './redis';

const INCREMENT_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

const DECREMENT_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
  local current = redis.call('DECR', KEYS[1])
  if current <= 0 then
    redis.call('DEL', KEYS[1])
    return 0
  end
  return current
end
return 0
`;

export interface RedisRateLimitStoreOptions {
    /** Unique Redis key prefix for this rate limiter instance (e.g., 'rl:cust:login:') */
    prefix: string;
}

/**
 * Distributed Redis-backed Store for express-rate-limit (v8+).
 * Uses atomic Lua scripts for single-round-trip INCR+PEXPIRE and safe DECR cleanup.
 * Fails open on transient Redis outages so brief infrastructure blips do not 500 the API.
 */
export class RedisRateLimitStore implements Store {
    public readonly prefix: string;
    public readonly localKeys = false;
    private windowMs = 60_000;

    constructor(options: RedisRateLimitStoreOptions) {
        if (!options.prefix) {
            throw new Error('RedisRateLimitStore requires a non-empty unique prefix');
        }
        this.prefix = options.prefix;
    }

    init(options: Options): void {
        this.windowMs = options.windowMs;
    }

    private prefixKey(key: string): string {
        return `${this.prefix}${key}`;
    }

    async get(key: string): Promise<ClientRateLimitInfo | undefined> {
        try {
            const fullKey = this.prefixKey(key);
            const results = await redisClient.pipeline().get(fullKey).pttl(fullKey).exec();
            const rawVal = results?.[0]?.[1];
            const pttl = Number(results?.[1]?.[1] ?? -1);

            if (rawVal === null || rawVal === undefined) {
                return undefined;
            }

            const totalHits = Math.max(0, Number(rawVal) || 0);
            const resetTime = pttl > 0 ? new Date(Date.now() + pttl) : undefined;
            return { totalHits, resetTime };
        } catch (error) {
            console.warn(`[RateLimit:${this.prefix}] Redis GET error (failing open):`, error);
            return undefined;
        }
    }

    async increment(key: string): Promise<IncrementResponse> {
        const fullKey = this.prefixKey(key);
        try {
            const result = (await redisClient.eval(
                INCREMENT_SCRIPT,
                1,
                fullKey,
                String(this.windowMs)
            )) as [number | string, number | string];

            const totalHits = Math.max(1, Number(result?.[0]) || 1);
            const pttl = Number(result?.[1]);
            const resetTime = new Date(Date.now() + (pttl > 0 ? pttl : this.windowMs));
            return { totalHits, resetTime };
        } catch (error) {
            console.warn(`[RateLimit:${this.prefix}] Redis INCR error (failing open):`, error);
            return {
                totalHits: 1,
                resetTime: new Date(Date.now() + this.windowMs),
            };
        }
    }

    async decrement(key: string): Promise<void> {
        const fullKey = this.prefixKey(key);
        try {
            await redisClient.eval(DECREMENT_SCRIPT, 1, fullKey);
        } catch (error) {
            console.warn(`[RateLimit:${this.prefix}] Redis DECR error:`, error);
        }
    }

    async resetKey(key: string): Promise<void> {
        const fullKey = this.prefixKey(key);
        try {
            await redisClient.del(fullKey);
        } catch (error) {
            console.warn(`[RateLimit:${this.prefix}] Redis DEL error:`, error);
        }
    }
}

import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool, type PoolConfig } from 'pg';
import * as schema from './schema';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env.local') });

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export const DB_POOL_MAX = parseBoundedInt(process.env.DB_POOL_MAX, 10, 1, 100);
export const DB_IDLE_TIMEOUT_MS = parseBoundedInt(process.env.DB_IDLE_TIMEOUT_MS, 30_000, 1_000, 300_000);
export const DB_CONNECTION_TIMEOUT_MS = parseBoundedInt(process.env.DB_CONNECTION_TIMEOUT_MS, 5_000, 500, 60_000);
export const DB_QUERY_TIMEOUT_MS = parseBoundedInt(process.env.DB_QUERY_TIMEOUT_MS, 15_000, 1_000, 120_000);

type PoolConnectionMode = 'transaction-pooler' | 'session-pooler' | 'direct' | 'unknown';

function inspectDatabaseUrl(connectionString: string): {
  host: string;
  port: string;
  mode: PoolConnectionMode;
  isDirectSupabaseHost: boolean;
} {
  const parsed = new URL(connectionString);
  const host = parsed.hostname.toLowerCase();
  const port = parsed.port || '5432';
  const isPoolerHost = host.endsWith('.pooler.supabase.com');
  const isDirectSupabaseHost = /^db\.[a-z0-9-]+\.supabase\.co$/i.test(host);
  const pgbouncerFlag = parsed.searchParams.get('pgbouncer')?.toLowerCase() === 'true';

  let mode: PoolConnectionMode = 'direct';
  if (port === '6543' || pgbouncerFlag) {
    mode = 'transaction-pooler';
  } else if (isPoolerHost) {
    mode = 'session-pooler';
  }

  return { host, port, mode, isDirectSupabaseHost };
}

/**
 * NOTE ON SUPAVISOR TRANSACTION MODE (:6543) COMPATIBILITY:
 * Do NOT pass `statement_timeout`, `lock_timeout`, `idle_in_transaction_session_timeout`,
 * or `options` in `PoolConfig`. `node-postgres` transmits those inside the Postgres
 * StartupMessage packet, which Supavisor Transaction Mode (:6543) rejects with
 * `08P01: unsupported startup parameter`.
 *
 * Instead:
 * - Client-side `query_timeout` runs purely inside `pg` and works identically on
 *   direct (:5432), Supavisor Session (:5432), and Supavisor Transaction (:6543).
 * - Server-side `statement_timeout` / `lock_timeout` / `idle_in_transaction_session_timeout`
 *   are enforced at the PostgreSQL role level (`ALTER ROLE storefront_rls SET ...`).
 */
const poolConfig: PoolConfig = {
  connectionString: process.env.DATABASE_URL,
  max: DB_POOL_MAX,
  idleTimeoutMillis: DB_IDLE_TIMEOUT_MS,
  connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS,
  query_timeout: DB_QUERY_TIMEOUT_MS,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
};

export const pool = new Pool(poolConfig);

// Prevent unhandled 'error' events from crashing Node.js when Supabase restarts
// or a cloud NAT gateway drops an idle TCP socket.
pool.on('error', (err) => {
  console.error('[DB Pool] Unexpected error on idle PostgreSQL client:', err.message);
});

export const db = drizzle(pool, { schema });

/**
 * Startup validation for database connectivity and production pooling topology (C1).
 * Warns loudly if production runs directly against Supabase :5432 instead of a
 * Transaction Pooler (:6543), or if DB_POOL_MAX risks exhausting Postgres max_connections.
 */
export function assertDatabaseConfig(): void {
  const connectionString = process.env.DATABASE_URL?.trim() || '';
  if (!connectionString) {
    throw new Error('FATAL: DATABASE_URL is not configured');
  }

  let info: ReturnType<typeof inspectDatabaseUrl>;
  try {
    info = inspectDatabaseUrl(connectionString);
  } catch {
    throw new Error('FATAL: DATABASE_URL is not a valid PostgreSQL connection URL');
  }

  const parsed = new URL(connectionString);
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`FATAL: DATABASE_URL must use postgres:// or postgresql:// protocol (got "${parsed.protocol}")`);
  }

  if (process.env.NODE_ENV === 'production') {
    if (info.isDirectSupabaseHost && info.port === '5432') {
      console.warn(
        '[DB WARNING] Production DATABASE_URL points directly to Supabase :5432 without a Transaction Pooler (:6543). ' +
        'On micro/small tiers (max_connections=60), multi-instance scaling can exhaust connections. ' +
        'Switch DATABASE_URL to Supavisor/PgBouncer Transaction Mode (:6543) and keep DIRECT_URL (:5432) for migrations.'
      );
    }
    if (info.mode !== 'transaction-pooler' && DB_POOL_MAX > 20) {
      console.warn(
        `[DB WARNING] DB_POOL_MAX=${DB_POOL_MAX} is high for non-transaction-pooled mode ("${info.mode}"). ` +
        'Keep DB_POOL_MAX conservative across instances so total connections stay below PostgreSQL max_connections.'
      );
    }
  }

  console.log(
    `[DB Pool] Initialized (mode=${info.mode}, port=${info.port}, max=${DB_POOL_MAX}, ` +
    `connTimeout=${DB_CONNECTION_TIMEOUT_MS}ms, idleTimeout=${DB_IDLE_TIMEOUT_MS}ms, queryTimeout=${DB_QUERY_TIMEOUT_MS}ms)`
  );
}

let poolClosed = false;

/**
 * Gracefully drains active PostgreSQL pool connections on process shutdown.
 */
export async function closeDatabasePool(): Promise<void> {
  if (poolClosed) return;
  poolClosed = true;
  await pool.end();
}

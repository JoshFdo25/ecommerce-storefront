import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../../../.env.local') });

const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseServiceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';

/**
 * Shared server-side Supabase Storage / service-role singleton (R2 M4).
 * Disables browser-oriented session persistence and auto-refresh timers.
 */
export const supabaseAdmin = createClient(supabaseUrl, supabaseServiceRoleKey, {
    auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
    },
});

/**
 * Safely parses a Supabase Storage public URL and returns the object path within `bucket`,
 * or `null` if the URL is empty, malformed, or does not reference `/${bucket}/`.
 */
export function extractStorageObjectPath(url: string | null | undefined, bucket: string): string | null {
    if (!url || !bucket) return null;
    try {
        const urlObj = new URL(url);
        const marker = `/${bucket}/`;
        const segments = urlObj.pathname.split(marker);
        return segments.length > 1 && segments[1] ? segments[1] : null;
    } catch {
        return null;
    }
}

/**
 * Best-effort removal of Supabase Storage objects. Never throws so post-commit cleanup
 * or rollback orphan cleanup cannot mask the primary response or error.
 */
export async function removeStorageObjectsSafely(bucket: string, paths: string[]): Promise<void> {
    const cleanPaths = Array.from(new Set(paths.map((p) => p.trim()).filter(Boolean)));
    if (cleanPaths.length === 0) return;

    try {
        const { error } = await supabaseAdmin.storage.from(bucket).remove(cleanPaths);
        if (error) {
            console.error(`[Storage] Failed to remove object(s) from "${bucket}":`, error.message);
        }
    } catch (err) {
        console.error(`[Storage] Unexpected error removing object(s) from "${bucket}":`, err);
    }
}

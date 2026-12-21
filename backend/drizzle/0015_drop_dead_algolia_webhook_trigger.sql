-- ==============================================================================
-- 0015: DROP DEAD "sync-products-to-algolia" WEBHOOK TRIGGER ON public.products
--       (Supabase Performance Audit — C2)
-- ==============================================================================
-- Background:
--   A legacy development webhook trigger ("sync-products-to-algolia") remained
--   attached to public.products AFTER INSERT OR DELETE OR UPDATE, firing an
--   outbound supabase_functions.http_request() POST (5,000 ms timeout) to a dead
--   serveousercontent.com tunnel URL on EVERY product write — including every
--   checkout stock decrement (reserve_product_stock) and sweeper/refund restock.
--   It also embedded a hardcoded x-webhook-secret header in pg_trigger metadata.
--
-- Fix:
--   Drop the obsolete trigger idempotently so product writes and inventory stock
--   updates no longer enqueue failed pg_net HTTP calls.

DROP TRIGGER IF EXISTS "sync-products-to-algolia" ON public.products;

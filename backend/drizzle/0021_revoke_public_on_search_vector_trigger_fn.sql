-- ==============================================================================
-- 0021: REVOKE PUBLIC EXECUTE ON products_search_vector_update()
--       (Supabase Performance Audit Round 3 — L4)
-- ==============================================================================
-- Aligns `public.products_search_vector_update()` with all other custom public
-- functions (`anon = false`, `authenticated = false`, `storefront_rls = true`),
-- matching `public.products_attributes_normalized_update()` from migration 0016.

REVOKE ALL ON FUNCTION public.products_search_vector_update()
    FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.products_search_vector_update()
    TO postgres, service_role, storefront_rls;

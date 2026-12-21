-- ==============================================================================
-- 0016: SCOPE tsvectorupdate TRIGGER & INDEX NORMALIZED PRODUCT ATTRIBUTES
--       (Supabase Performance Audit — H3 & H2)
-- ==============================================================================
-- 1. (H3) Narrow `tsvectorupdate` on public.products from `BEFORE INSERT OR UPDATE`
--    to `BEFORE INSERT OR UPDATE OF name, description` so checkout stock decrements,
--    sweeper stock restores, and price/image edits never recompute to_tsvector().
-- 2. (H2) Add `products.attributes_normalized` (lowercase trimmed keys mapped to
--    lowercase trimmed JSONB string arrays) maintained automatically by a trigger
--    scoped strictly to `BEFORE INSERT OR UPDATE OF attributes`. Replace the unused
--    `attributes_idx` with `idx_products_attributes_normalized USING gin
--    (attributes_normalized jsonb_path_ops)` so case-insensitive search filters use
--    pure `@>` GIN index scans instead of per-row correlated `jsonb_each` subqueries.

-- ------------------------------------------------------------------------------
-- 1. H3: Scope tsvectorupdate trigger strictly to name & description changes
-- ------------------------------------------------------------------------------
DROP TRIGGER IF EXISTS tsvectorupdate ON public.products;

CREATE TRIGGER tsvectorupdate
    BEFORE INSERT OR UPDATE OF name, description ON public.products
    FOR EACH ROW
    EXECUTE FUNCTION public.products_search_vector_update();

-- ------------------------------------------------------------------------------
-- 2. H2: Add attributes_normalized column, normalizer function, scoped trigger,
--        backfill existing rows, and swap dead attributes_idx for GIN index
-- ------------------------------------------------------------------------------
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS attributes_normalized jsonb;

CREATE OR REPLACE FUNCTION public.normalize_product_attributes(attrs jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE
        WHEN attrs IS NULL OR jsonb_typeof(attrs) <> 'object' THEN NULL
        ELSE (
            SELECT jsonb_object_agg(norm_key, norm_vals)
            FROM (
                SELECT
                    lower(btrim(kv.key)) AS norm_key,
                    jsonb_agg(DISTINCT lower(btrim(v.txt)) ORDER BY lower(btrim(v.txt))) AS norm_vals
                FROM jsonb_each(attrs) AS kv(key, val)
                CROSS JOIN LATERAL (
                    SELECT elem #>> '{}' AS txt
                    FROM jsonb_array_elements(
                        CASE
                            WHEN jsonb_typeof(kv.val) = 'array' THEN kv.val
                            WHEN jsonb_typeof(kv.val) = 'null' THEN '[]'::jsonb
                            ELSE jsonb_build_array(kv.val)
                        END
                    ) AS elem
                    WHERE jsonb_typeof(elem) <> 'null'
                ) AS v
                WHERE btrim(kv.key) <> ''
                  AND v.txt IS NOT NULL
                  AND btrim(v.txt) <> ''
                GROUP BY lower(btrim(kv.key))
            ) normalized
        )
    END;
$$;

CREATE OR REPLACE FUNCTION public.products_attributes_normalized_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    NEW.attributes_normalized := public.normalize_product_attributes(NEW.attributes);
    RETURN NEW;
END;
$$;

-- Restrict function execution strictly to internal/backend roles (never anon/authenticated Data API)
REVOKE ALL ON FUNCTION public.normalize_product_attributes(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_product_attributes(jsonb) TO postgres, service_role, storefront_rls;

REVOKE ALL ON FUNCTION public.products_attributes_normalized_update() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.products_attributes_normalized_update() TO postgres, service_role, storefront_rls;

DROP TRIGGER IF EXISTS products_attributes_normalized_trigger ON public.products;

CREATE TRIGGER products_attributes_normalized_trigger
    BEFORE INSERT OR UPDATE OF attributes ON public.products
    FOR EACH ROW
    EXECUTE FUNCTION public.products_attributes_normalized_update();

-- Backfill existing products atomically
UPDATE public.products
SET attributes_normalized = public.normalize_product_attributes(attributes)
WHERE attributes_normalized IS DISTINCT FROM public.normalize_product_attributes(attributes);

-- Replace unusable attributes_idx with GIN jsonb_path_ops on attributes_normalized
DROP INDEX IF EXISTS public.attributes_idx;

CREATE INDEX IF NOT EXISTS idx_products_attributes_normalized
    ON public.products USING gin (attributes_normalized jsonb_path_ops);

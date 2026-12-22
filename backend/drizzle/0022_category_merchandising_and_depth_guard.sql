-- ==============================================================================
-- 0022: CATEGORY MERCHANDISING CONTROLS, ON DELETE RESTRICT & MAX-DEPTH GUARD
--       (Category Hierarchy & UX Upgrade — Phase 1.1)
-- ==============================================================================
-- 1. Add `display_order` (integer >= 0, default 0) and `is_active` (boolean,
--    default true) to `public.categories`.
-- 2. Replace `categories_parent_id_fkey` `ON DELETE SET NULL` with
--    `ON DELETE RESTRICT` so deleting a parent with subcategories can never
--    silently orphan children into top-level departments.
-- 3. Add column-scoped trigger `enforce_category_max_depth` (`BEFORE INSERT OR
--    UPDATE OF parent_id`) locking `NEW.parent_id` with `FOR NO KEY UPDATE` to
--    guarantee strict 2-level hierarchy and zero cycles even under concurrent
--    writes, while preserving HOT updates on all other columns.
-- 4. Lock down trigger function execution to internal/backend roles only
--    (`postgres, service_role, storefront_rls`) and refresh planner stats.

-- ------------------------------------------------------------------------------
-- 1. Merchandising columns + check constraint
-- ------------------------------------------------------------------------------
ALTER TABLE public.categories
    ADD COLUMN IF NOT EXISTS display_order integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'categories_display_order_non_negative_check'
          AND conrelid = 'public.categories'::regclass
    ) THEN
        ALTER TABLE public.categories
            ADD CONSTRAINT categories_display_order_non_negative_check
            CHECK (display_order >= 0);
    END IF;
END
$$;

-- ------------------------------------------------------------------------------
-- 2. Enforce ON DELETE RESTRICT on self-referencing parent_id FK
-- ------------------------------------------------------------------------------
ALTER TABLE public.categories
    DROP CONSTRAINT IF EXISTS categories_parent_id_fkey;

ALTER TABLE public.categories
    ADD CONSTRAINT categories_parent_id_fkey
    FOREIGN KEY (parent_id)
    REFERENCES public.categories(id)
    ON DELETE RESTRICT;

-- ------------------------------------------------------------------------------
-- 3. Concurrency-safe 2-level hierarchy & cycle guard trigger
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_category_max_depth()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_parent_parent_id uuid;
    v_parent_exists boolean;
BEGIN
    IF NEW.parent_id IS NULL THEN
        RETURN NEW;
    END IF;

    -- Self-parent check (belt-and-suspenders alongside CHECK constraint)
    IF NEW.id IS NOT NULL AND NEW.parent_id = NEW.id THEN
        RAISE EXCEPTION 'A category cannot be its own parent'
            USING ERRCODE = '23514';
    END IF;

    -- Lock the referenced parent row with FOR NO KEY UPDATE so concurrent updates
    -- changing `parent_id` serialize cleanly and cannot form 3-level chains or A <-> B cycles.
    SELECT true, c.parent_id
      INTO v_parent_exists, v_parent_parent_id
    FROM public.categories c
    WHERE c.id = NEW.parent_id
    FOR NO KEY UPDATE;

    -- Missing parent falls through to FK constraint (23503) cleanly
    IF NOT COALESCE(v_parent_exists, false) THEN
        RETURN NEW;
    END IF;

    IF v_parent_parent_id IS NOT NULL THEN
        RAISE EXCEPTION 'Subcategories cannot be nested deeper than 2 levels'
            USING ERRCODE = '23514';
    END IF;

    -- On UPDATE, prevent demoting a root parent that already has subcategories
    IF TG_OP = 'UPDATE' AND EXISTS (
        SELECT 1
        FROM public.categories child
        WHERE child.parent_id = NEW.id
    ) THEN
        RAISE EXCEPTION 'A parent category with subcategories cannot become a subcategory'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_category_max_depth()
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_category_max_depth()
    TO postgres, service_role, storefront_rls;

DROP TRIGGER IF EXISTS enforce_category_max_depth_trigger ON public.categories;

CREATE TRIGGER enforce_category_max_depth_trigger
    BEFORE INSERT OR UPDATE OF parent_id ON public.categories
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_category_max_depth();

-- ------------------------------------------------------------------------------
-- 4. Refresh table statistics
-- ------------------------------------------------------------------------------
ANALYZE public.categories;

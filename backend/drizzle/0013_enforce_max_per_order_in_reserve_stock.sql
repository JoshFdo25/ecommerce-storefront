-- ==============================================================================
-- 0013: ENFORCE max_per_order IN reserve_product_stock() (H3)
-- ==============================================================================
-- Prevents bypassing per-product purchase caps at checkout time and returns
-- human-readable product names rather than raw UUIDs on stock/limit violations.

CREATE OR REPLACE FUNCTION public.reserve_product_stock(p_product_id uuid, p_quantity integer)
RETURNS TABLE (
    id uuid,
    name text,
    price bigint,
    stock_quantity integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_product record;
BEGIN
    IF p_quantity IS NULL OR p_quantity <= 0 THEN
        RAISE EXCEPTION 'Invalid reservation quantity';
    END IF;

    SELECT p.id, p.name, p.price, p.stock_quantity, p.max_per_order
    INTO v_product
    FROM public.products p
    WHERE p.id = p_product_id AND p.is_active = true
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'One or more items in your cart are no longer available';
    END IF;

    IF v_product.max_per_order IS NOT NULL AND p_quantity > v_product.max_per_order THEN
        RAISE EXCEPTION 'Item "%" exceeds the maximum quantity per order (%)', v_product.name, v_product.max_per_order;
    END IF;

    IF v_product.stock_quantity IS NULL OR v_product.stock_quantity < p_quantity THEN
        RAISE EXCEPTION 'Item "%" is out of stock', v_product.name;
    END IF;

    UPDATE public.products p
    SET stock_quantity = p.stock_quantity - p_quantity
    WHERE p.id = p_product_id
    RETURNING p.id, p.name, p.price, p.stock_quantity
    INTO id, name, price, stock_quantity;

    RETURN NEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_product_stock(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reserve_product_stock(uuid, integer) TO storefront_rls, postgres;

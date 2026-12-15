-- ==============================================================================
-- 0008: MATCH reserve_product_stock.price RETURN TYPE TO products.price (bigint)
-- ==============================================================================
-- `public.products.price` is `bigint` (minor currency units). Update the
-- SECURITY DEFINER stock reservation helper so its RETURNS TABLE column matches
-- `bigint` exactly instead of narrowing to `integer`.

DROP FUNCTION IF EXISTS public.reserve_product_stock(uuid, integer);

CREATE FUNCTION public.reserve_product_stock(p_product_id uuid, p_quantity integer)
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

    SELECT p.id, p.name, p.price, p.stock_quantity
    INTO v_product
    FROM public.products p
    WHERE p.id = p_product_id AND p.is_active = true
    FOR UPDATE;

    IF NOT FOUND OR v_product.stock_quantity < p_quantity THEN
        RAISE EXCEPTION 'Item % is out of stock', p_product_id;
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

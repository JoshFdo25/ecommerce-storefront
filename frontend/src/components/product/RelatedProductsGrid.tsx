import { ProductCard } from '@/components/product/ProductCard';

async function getRelatedProducts(categorySlug: string, currentProductId: string, price: number, attributes: any) {
  if (!categorySlug) return [];
  try {
    const results = new Map<string, any>(); // Map ensures unique products by ID

    // 1. Primary Query: Price range +/- 30%
    const priceInDollars = price / 100;
    const minPrice = Math.floor(priceInDollars * 0.7);
    const maxPrice = Math.ceil(priceInDollars * 1.3);

    const queryParams = new URLSearchParams({
      categorySlug: categorySlug,
      limit: '8', // Request a bit more in case of current product match
      minPrice: minPrice.toString(),
      maxPrice: maxPrice.toString()
    });

    // If there's a Brand attribute, include it for a highly relevant match
    if (attributes) {
      const brandKey = Object.keys(attributes).find(k => k.toLowerCase() === 'brand');
      if (brandKey) {
        queryParams.append('attributes', JSON.stringify({ [brandKey]: attributes[brandKey] }));
      }
    }

    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/catalog/search?${queryParams.toString()}`, {
      next: { tags: ['catalog'] }, // Allow on-demand revalidation
    });

    if (res.ok) {
      const data = await res.json();
      (data.hits || []).forEach((p: any) => {
        if (p.id !== currentProductId) results.set(p.id, p);
      });
    }

    // 2. Secondary Query: Fallback to same category if we didn't find 4 matches
    if (results.size < 4) {
      const fallbackRes = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/catalog/search?categorySlug=${encodeURIComponent(categorySlug)}&limit=10`, {
        next: { tags: ['catalog'] },
      });

      if (fallbackRes.ok) {
        const fallbackData = await fallbackRes.json();
        for (const p of (fallbackData.hits || [])) {
          if (p.id !== currentProductId && !results.has(p.id)) {
            results.set(p.id, p);
          }
          if (results.size >= 4) break; // Stop once we have 4
        }
      }
    }

    return Array.from(results.values()).slice(0, 4);
  } catch (error) {
    console.error("Error fetching related products:", error);
    return [];
  }
}

interface RelatedProductsGridProps {
  categorySlug: string;
  productId: string;
  price: number;
  attributes: any;
}

export async function RelatedProductsGrid({ categorySlug, productId, price, attributes }: RelatedProductsGridProps) {
  const relatedProducts = await getRelatedProducts(categorySlug, productId, price, attributes);

  if (relatedProducts.length === 0) return null;

  return (
    <div className="mt-24 pt-16 border-t border-border/40">
      <h2 className="text-2xl font-bold text-foreground mb-8">You Might Also Like</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        {relatedProducts.map((p: any) => (
          <div key={p.id} className="h-full">
            <ProductCard product={{
              id: p.id,
              name: p.name,
              slug: p.slug,
              price: p.price,
              stockQuantity: p.stockQuantity,
              images: p.images
            }} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function RelatedProductsSkeleton() {
  return (
    <div className="mt-24 pt-16 border-t border-border/40">
      <h2 className="text-2xl font-bold text-foreground mb-8">You Might Also Like</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="border border-border rounded-xl overflow-hidden bg-card h-full flex flex-col animate-pulse">
            <div className="aspect-square relative bg-muted" />
            <div className="p-4 flex flex-col flex-grow justify-between">
              <div>
                <div className="h-6 bg-muted/60 rounded w-3/4 mb-3" />
                <div className="h-4 bg-muted/60 rounded w-full mb-1" />
              </div>
              <div className="mt-4">
                <div className="h-6 bg-muted/60 rounded w-1/4" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

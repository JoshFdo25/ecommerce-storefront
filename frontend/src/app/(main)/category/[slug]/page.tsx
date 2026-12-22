import { formatCurrency } from '@/lib/utils';
import { ChevronRight, Search } from 'lucide-react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ImageWithFallback } from '@/components/ui/image-with-fallback';
import { SortDropdown } from '@/components/catalog/SortDropdown';
import { FilterSidebar } from '@/components/catalog/FilterSidebar';
import { PaginationControls } from '@/components/catalog/PaginationControls';
import { CategoryFilterPills } from '@/components/catalog/CategoryFilterPills';

interface CatalogHit {
  id: string;
  name: string;
  slug: string;
  price: number;
  stockQuantity: number;
  images?: string[] | null;
}

function Hit({ hit }: { hit: CatalogHit }) {
  const imageUrl = Array.isArray(hit.images) && hit.images.length > 0
    ? hit.images[0]
    : '';

  return (
    <Link href={`/product/${hit.slug}`} className="group block h-full">
      <div className="border border-border/50 rounded-2xl overflow-hidden bg-card transition-all duration-300 hover:shadow-md hover:-translate-y-1 h-full flex flex-col relative">
        {hit.stockQuantity > 0 && (
          <div className="absolute top-3 left-3 z-10 bg-emerald-500/10 text-emerald-600 px-2.5 py-1 rounded-full text-xs font-semibold backdrop-blur-md border border-emerald-500/20">
            In Stock
          </div>
        )}
        <div className="aspect-square relative overflow-hidden bg-zinc-100 rounded-t-2xl">
          <ImageWithFallback
            src={imageUrl}
            alt={hit.name}
            fill
            sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
            loading="lazy"
            className="object-cover transition-transform duration-500 ease-out group-hover:scale-105"
          />
        </div>
        <div className="p-5 flex flex-col flex-grow justify-between">
          <div>
            <h3 className="font-semibold text-foreground line-clamp-1">{hit.name}</h3>
          </div>
          <div className="mt-4 flex flex-col gap-3">
            <span className="text-xl font-bold text-zinc-900 dark:text-white">
              {formatCurrency(hit.price)}
            </span>
            <div className="w-full bg-zinc-900 dark:bg-white text-white dark:text-zinc-900 text-sm font-medium py-2.5 rounded-lg text-center opacity-90 group-hover:opacity-100 transition-opacity">
              View Details
            </div>
          </div>
        </div>
      </div>
    </Link>
  );
}

export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { slug } = await params;
  const resolvedParams = await searchParams;

  const queryParams = new URLSearchParams();
  queryParams.set('categorySlug', slug);
  if (resolvedParams.categorySlug && resolvedParams.categorySlug !== slug) {
    queryParams.set('subcategorySlug', String(resolvedParams.categorySlug));
  }
  queryParams.set('limit', '12');
  if (resolvedParams.minPrice) queryParams.set('minPrice', String(resolvedParams.minPrice));
  if (resolvedParams.maxPrice) queryParams.set('maxPrice', String(resolvedParams.maxPrice));
  if (resolvedParams.sort) queryParams.set('sort', String(resolvedParams.sort));
  if (resolvedParams.page) queryParams.set('page', String(resolvedParams.page));
  if (resolvedParams.attributes) queryParams.set('attributes', String(resolvedParams.attributes));

  const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/catalog/search?${queryParams.toString()}`, {
    next: { tags: ['catalog'] }
  });

  const data = res.ok ? await res.json() : { hits: [], facets: {}, totalPages: 0 };

  if (data?.categoryNotFound) {
    notFound();
  }

  const hasNoResults = !data?.hits || data.hits.length === 0;

  const categoryName = data.currentCategory?.name || slug
    .split('-')
    .map((word: string) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

  const parentName = data.currentCategory?.parentName;
  const parentSlug = data.currentCategory?.parentSlug;

  return (
    <div className="min-h-screen bg-zinc-50/50 dark:bg-background pb-20">
      {/* Header & Breadcrumb */}
      <div className="bg-background border-b border-border/40">
        <div className="max-w-7xl mx-auto px-4 py-8">
          <nav className="flex items-center text-sm text-muted-foreground mb-4 flex-wrap gap-y-1">
            <Link href="/" className="hover:text-primary transition-colors">Home</Link>
            <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
            <Link href="/category" className="hover:text-primary transition-colors">Categories</Link>
            {parentName && parentSlug && (
              <>
                <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
                <Link href={`/category/${parentSlug}`} className="hover:text-primary transition-colors">
                  {parentName}
                </Link>
              </>
            )}
            <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
            <span className="text-foreground font-medium">{categoryName}</span>
          </nav>
          <h1 className="text-3xl lg:text-4xl font-extrabold tracking-tight text-foreground">
            {categoryName}
          </h1>

          {/* Subcategory Filter Pills */}
          {data.currentCategory?.subcategories && data.currentCategory.subcategories.length > 0 && (
            <CategoryFilterPills
              categoryName={categoryName}
              totalHits={data.totalHits ?? data.hits.length}
              subcategories={data.currentCategory.subcategories}
              categoryFacets={data.categoryFacets || []}
            />
          )}
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex flex-col md:flex-row gap-8 items-start">
          <FilterSidebar
            facets={data.facets || {}}
            showCategoryFilter={false}
            forceShowFacets={true}
            priceRange={data.priceRange}
          />

          {/* Main Content */}
          <main className="flex-1 w-full">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-4">
              <span className="text-sm text-muted-foreground">
                {data.totalHits ?? data.hits.length} products found
              </span>
              <div className="flex items-center gap-2">
                <span className="text-sm font-medium whitespace-nowrap">Sort by:</span>
                <SortDropdown isSearch={false} />
              </div>
            </div>

            <div className="mb-8">
              {hasNoResults && (
                <div className="flex flex-col items-center justify-center py-20 bg-card border border-border/50 rounded-2xl">
                  <Search className="w-12 h-12 text-muted-foreground mb-4 opacity-50" />
                  <h2 className="text-xl font-semibold mb-2">No products found</h2>
                  <p className="text-muted-foreground">Try adjusting your filters.</p>
                </div>
              )}

              {!hasNoResults && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                  {data.hits.map((hit: CatalogHit) => (
                    <div key={hit.id} className="h-full">
                      <Hit hit={hit} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Pagination */}
            {!hasNoResults && data.totalPages > 1 && (
              <PaginationControls totalPages={data.totalPages} />
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

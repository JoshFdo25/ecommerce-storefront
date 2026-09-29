'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { formatCurrency } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from '@/components/ui/sheet';
import { Filter, ChevronRight, Search, Loader2, ChevronLeft } from 'lucide-react';
import Link from 'next/link';
import Image from 'next/image';
import { useSearch } from '@/hooks/useSearch';
import { useState, useEffect } from 'react';

function Hit({ hit }: { hit: any }) {
  const imageUrl = Array.isArray(hit.images) && hit.images.length > 0
    ? hit.images[0]
    : 'https://via.placeholder.com/400';

  return (
    <Link href={`/product/${hit.slug}`} className="group block h-full">
      <div className="border border-border/50 rounded-2xl overflow-hidden bg-card transition-all duration-300 hover:shadow-md hover:-translate-y-1 h-full flex flex-col relative">
        {hit.stockQuantity > 0 && (
          <div className="absolute top-3 left-3 z-10 bg-emerald-500/10 text-emerald-600 px-2.5 py-1 rounded-full text-xs font-semibold backdrop-blur-md border border-emerald-500/20">
            In Stock
          </div>
        )}
        <div className="aspect-square relative overflow-hidden bg-zinc-100 rounded-t-2xl">
          <Image
            src={imageUrl}
            alt={hit.name}
            fill
            sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
            priority
            className="object-cover transition-transform duration-500 ease-out group-hover:scale-105"
          />
        </div>
        <div className="p-5 flex flex-col flex-grow justify-between">
          <div>
            {hit.categoryName && (
              <span className="text-xs uppercase tracking-wider text-muted-foreground font-medium mb-1 block">
                {hit.categoryName}
              </span>
            )}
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

function ProductSkeleton() {
  return (
    <div className="border border-border rounded-xl overflow-hidden bg-card h-full flex flex-col animate-pulse">
      <div className="aspect-square relative bg-muted" />
      <div className="p-4 flex flex-col flex-grow justify-between">
        <div>
          <div className="h-6 bg-muted/60 rounded w-3/4 mb-3" />
          <div className="h-4 bg-muted/60 rounded w-full mb-1" />
          <div className="h-4 bg-muted/60 rounded w-5/6" />
        </div>
        <div className="mt-4">
          <div className="h-6 bg-muted/60 rounded w-1/4" />
        </div>
      </div>
    </div>
  );
}

function SearchContent() {
  const searchParams = useSearchParams();
  const query = searchParams.get('q') || '';
  
  const [cursorHistory, setCursorHistory] = useState<string[]>([]);
  
  const { data, isLoading, isFetching, params, setParams } = useSearch({ 
    q: query, 
    limit: 12 
  });

  // Keep query sync if URL changes
  useEffect(() => {
    setParams(p => ({ ...p, q: query, cursor: undefined }));
    setCursorHistory([]); // Reset pagination on new query
  }, [query, setParams]);

  const hasNoResults = !isLoading && (!data?.hits || data.hits.length === 0);

  const handleNextPage = () => {
    if (data?.nextCursor) {
      setCursorHistory(prev => [...prev, params.cursor || '']);
      setParams(p => ({ ...p, cursor: data.nextCursor }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handlePrevPage = () => {
    if (cursorHistory.length > 0) {
      const prevCursor = cursorHistory[cursorHistory.length - 1];
      setCursorHistory(prev => prev.slice(0, -1));
      setParams(p => ({ ...p, cursor: prevCursor || undefined }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="min-h-screen bg-zinc-50/50 dark:bg-background">
      {/* Top Header & Breadcrumbs */}
      <div className="bg-background border-b border-border/40">
        <div className="container mx-auto px-4 py-8">
          <nav className="flex items-center text-sm text-muted-foreground mb-4">
            <Link href="/" className="hover:text-primary transition-colors">Home</Link>
            <ChevronRight className="w-4 h-4 mx-1" />
            <span className="text-foreground font-medium">Search</span>
          </nav>
          <h1 className="text-3xl font-extrabold tracking-tight text-foreground flex items-center gap-4">
            Search results for "{query}"
            {isFetching && !isLoading && <Loader2 className="w-5 h-5 animate-spin text-muted-foreground" />}
          </h1>
        </div>
      </div>

      <div className="container mx-auto px-4 py-8">
        <div className="flex flex-col md:flex-row gap-8">
          {/* Mobile Filter Button (Sheet) */}
          <div className="md:hidden mb-4">
            <Sheet>
              <SheetTrigger render={
                <Button variant="outline" className="w-full flex items-center gap-2">
                  <Filter className="w-4 h-4" />
                  Filters
                </Button>
              } />
              <SheetContent side="left" className="w-[300px] sm:w-[400px]">
                <SheetTitle className="mb-4">Filters</SheetTitle>
                <div className="space-y-6 text-sm text-muted-foreground">
                  Dynamic filters coming soon...
                </div>
              </SheetContent>
            </Sheet>
          </div>

          {/* Desktop Sidebar */}
          <aside className="hidden md:block w-64 flex-shrink-0">
            <div className="sticky top-28 bg-card rounded-2xl border border-border/50 p-6 shadow-sm">
              <div className="flex items-center justify-between mb-6">
                <h3 className="font-semibold text-lg">Filters</h3>
                <Button variant="ghost" className="text-xs text-muted-foreground h-auto p-0">Reset</Button>
              </div>

              <div className="space-y-6 text-sm text-muted-foreground">
                  Dynamic filters coming soon...
              </div>
            </div>
          </aside>

          {/* Main Content */}
          <main className="flex-1">
            <div className="mb-8">
              {isLoading && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                  {Array.from({ length: 8 }).map((_, i) => (
                    <ProductSkeleton key={i} />
                  ))}
                </div>
              )}

              {hasNoResults && (
                <div className="flex flex-col items-center justify-center py-20 bg-card border border-border/50 rounded-2xl">
                  <Search className="w-12 h-12 text-muted-foreground mb-4 opacity-50" />
                  <h2 className="text-xl font-semibold mb-2">No products found</h2>
                  <p className="text-muted-foreground">Try adjusting your filters or search query.</p>
                </div>
              )}

              {!isLoading && !hasNoResults && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                  {data?.hits.map((hit: any) => (
                    <div key={hit.id} className="h-full">
                      <Hit hit={hit} />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Keyset Pagination */}
            {!isLoading && !hasNoResults && (
              <div className="mt-8 flex justify-center gap-4">
                <Button 
                  variant="outline" 
                  onClick={handlePrevPage}
                  disabled={cursorHistory.length === 0}
                  className="w-32 flex items-center justify-center gap-2"
                >
                  <ChevronLeft className="w-4 h-4" /> Previous
                </Button>
                
                <Button 
                  variant="outline" 
                  onClick={handleNextPage}
                  disabled={!data?.nextCursor}
                  className="w-32 flex items-center justify-center gap-2"
                >
                  Next <ChevronRight className="w-4 h-4" />
                </Button>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-zinc-50/50 dark:bg-background flex items-center justify-center">
          <Loader2 className="w-8 h-8 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <SearchContent />
    </Suspense>
  );
}

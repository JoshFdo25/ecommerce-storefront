'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useTransition } from 'react';

export interface SubcategoryItem {
  id: string;
  name: string;
  slug: string;
  displayOrder?: number;
}

export interface CategoryFacetItem {
  id?: string;
  name: string;
  slug: string;
  count: number;
}

interface CategoryFilterPillsProps {
  categoryName: string;
  totalHits: number;
  subcategories: SubcategoryItem[];
  categoryFacets?: CategoryFacetItem[];
}

export function CategoryFilterPills({
  categoryName,
  totalHits,
  subcategories,
  categoryFacets = [],
}: CategoryFilterPillsProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  const selectedCategorySlug = searchParams.get('categorySlug') || '';

  const sortedSubcategories = useMemo(
    () =>
      [...subcategories].sort((a, b) => {
        const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
        if (orderDiff !== 0) return orderDiff;
        return a.name.localeCompare(b.name);
      }),
    [subcategories]
  );

  // Calculate the total product count for the parent category
  const parentTotalCount = categoryFacets.length > 0
    ? categoryFacets.reduce((acc, curr) => acc + (curr.count || 0), 0)
    : totalHits;

  const handleSelect = (slug: string | null) => {
    const params = new URLSearchParams(searchParams.toString());

    if (!slug || selectedCategorySlug === slug) {
      // Toggle off / reset back to all
      params.delete('categorySlug');
    } else {
      params.set('categorySlug', slug);
    }

    // Always reset attribute filters when switching categories since attributes belong to specific categories
    params.delete('attributes');
    params.delete('page');

    startTransition(() => {
      router.push(`?${params.toString()}`, { scroll: false });
    });
  };

  return (
    <div className="flex flex-wrap items-center gap-2 mt-5 pt-4 border-t border-border/40">
      <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mr-1">
        Categories:
      </span>

      {/* "All {categoryName}" Pill */}
      <button
        type="button"
        onClick={() => handleSelect(null)}
        disabled={isPending}
        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer ${
          !selectedCategorySlug
            ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 font-semibold shadow-sm'
            : 'bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-foreground border border-border/40'
        }`}
      >
        <span>All {categoryName}</span>
        <span className={`text-[10px] ${!selectedCategorySlug ? 'opacity-80' : 'text-muted-foreground'}`}>
          ({parentTotalCount})
        </span>
      </button>

      {/* Subcategory Pills */}
      {sortedSubcategories.map((sub) => {
        const count = categoryFacets.find((cf) => cf.id === sub.id || cf.slug === sub.slug)?.count ?? 0;
        const isSelected = selectedCategorySlug === sub.slug;

        return (
          <button
            key={sub.id}
            type="button"
            onClick={() => handleSelect(sub.slug)}
            disabled={isPending}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-medium transition-all cursor-pointer ${
              isSelected
                ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 font-semibold shadow-sm'
                : 'bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-foreground border border-border/40'
            }`}
          >
            <span>{sub.name}</span>
            <span className={`text-[10px] ${isSelected ? 'opacity-80' : 'text-muted-foreground'}`}>
              ({count})
            </span>
          </button>
        );
      })}
    </div>
  );
}


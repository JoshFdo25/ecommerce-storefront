'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useState, useEffect, useTransition, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTrigger, SheetTitle } from '@/components/ui/sheet';
import { Slider } from '@/components/ui/slider';
import { Filter, ChevronDown, ChevronUp, X } from 'lucide-react';

export interface CategoryFacet {
  id?: string;
  name: string;
  slug: string;
  count: number;
}

export interface PriceRange {
  min: number;
  max: number;
}

/**
 * Computes a clean, aesthetic upper price bound rounded to the nearest milestone:
 * - Up to $50: snaps to nearest $10 (e.g. $18 -> $20, $45 -> $50)
 * - Up to $100: snaps to nearest $25 (e.g. $79 -> $100)
 * - Up to $500: snaps to nearest $50 (e.g. $129 -> $150, $349 -> $350)
 * - Up to $2,000: snaps to nearest $100 (e.g. $1,199 -> $1,200)
 * - Above $2,000: snaps to nearest $250 (e.g. $2,150 -> $2,250)
 */
export function computeSmartMaxPrice(rawMax?: number | null): number {
  if (rawMax == null || rawMax <= 0 || isNaN(rawMax)) return 1000;

  if (rawMax <= 50) {
    return Math.ceil(rawMax / 10) * 10;
  }
  if (rawMax <= 100) {
    return Math.ceil(rawMax / 25) * 25;
  }
  if (rawMax <= 500) {
    return Math.ceil(rawMax / 50) * 50;
  }
  if (rawMax <= 2000) {
    return Math.ceil(rawMax / 100) * 100;
  }
  return Math.ceil(rawMax / 250) * 250;
}

interface FilterSidebarProps {
  facets: Record<string, string[]>;
  categoryFacets?: CategoryFacet[];
  forceShowFacets?: boolean;
  priceRange?: PriceRange;
  showCategoryFilter?: boolean;
}

interface FilterContentProps {
  minPrice: string;
  maxPrice: string;
  sliderValues: number[];
  sliderMin: number;
  sliderMax: number;
  sliderStep: number;
  handleSliderChange: (vals: number[]) => void;
  handleSliderCommit: (vals: number[]) => void;
  handleMinInputChange: (val: string) => void;
  handleMaxInputChange: (val: string) => void;
  handleInputBlur: () => void;
  handlePriceSubmit: (e: React.FormEvent) => void;
  handleClearPrice: () => void;
  categoryFacets: CategoryFacet[];
  selectedCategorySlug: string;
  handleCategoryToggle: (slug: string) => void;
  shouldShowFacets: boolean;
  facets: Record<string, string[]>;
  selectedAttributes: Record<string, string[]>;
  handleAttributeToggle: (key: string, val: string) => void;
  handleReset: () => void;
  isPending: boolean;
  idPrefix?: string;
  showHeader?: boolean;
  showCategoryFilter?: boolean;
}

// Extracted outside FilterSidebar so React maintains stable component identity and DOM focus
function FilterContent({
  minPrice,
  maxPrice,
  sliderValues,
  sliderMin,
  sliderMax,
  sliderStep,
  handleSliderChange,
  handleSliderCommit,
  handleMinInputChange,
  handleMaxInputChange,
  handleInputBlur,
  handlePriceSubmit,
  handleClearPrice,
  categoryFacets,
  selectedCategorySlug,
  handleCategoryToggle,
  shouldShowFacets,
  facets,
  selectedAttributes,
  handleAttributeToggle,
  handleReset,
  isPending,
  idPrefix = 'filter',
  showHeader = true,
  showCategoryFilter = true,
}: FilterContentProps) {
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});

  const toggleSection = (key: string) => {
    setExpandedSections((prev) => ({
      ...prev,
      [key]: !prev[key],
    }));
  };

  const hasPriceValue =
    (!!minPrice && Number(minPrice) > sliderMin) ||
    !!maxPrice ||
    sliderValues[0] > sliderMin ||
    sliderValues[1] < sliderMax;

  return (
    <>
      {/* Sidebar Header (rendered on desktop, hidden on mobile drawer which uses native sheet header) */}
      {showHeader && (
        <div className="flex items-center justify-between pb-3.5 border-b border-border/60">
          <div className="flex items-center gap-2">
            <h3 className="font-semibold text-base">Filters</h3>
            {isPending && (
              <span
                className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse"
                title="Updating products..."
              />
            )}
          </div>
          <Button
            variant="ghost"
            className="text-xs text-muted-foreground h-auto p-0 hover:text-foreground font-medium"
            onClick={handleReset}
          >
            Reset All
          </Button>
        </div>
      )}

      <div className="divide-y divide-border/60 text-sm text-foreground">
        {/* Dynamic Hybrid Price Filter (Dual-Range Slider + Synced Inputs) */}
        <div className="py-4">
          <div className="flex items-center justify-between mb-2">
            <h4 className="font-medium text-sm">Price Range</h4>
            {hasPriceValue && (
              <button
                type="button"
                onClick={handleClearPrice}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors font-medium"
              >
                Clear
              </button>
            )}
          </div>

          {/* Live Range Display */}
          <div className="flex items-center justify-between text-xs text-muted-foreground font-mono mb-2">
            <span>${sliderValues[0].toLocaleString()}</span>
            <span>${sliderValues[1].toLocaleString()}</span>
          </div>

          {/* Dual Range Slider (non-pushing collision behavior) */}
          <div className="px-1 mb-3">
            <Slider
              value={sliderValues}
              min={sliderMin}
              max={sliderMax}
              step={sliderStep}
              minStepsBetweenValues={0}
              thumbCollisionBehavior="none"
              onValueChange={handleSliderChange}
              onValueCommitted={handleSliderCommit}
            />
          </div>

          {/* Synced Numeric Companion Inputs (auto-applies on Enter or blur) */}
          <form onSubmit={handlePriceSubmit}>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground text-xs">$</span>
                <input
                  id={`${idPrefix}-min-price`}
                  type="number"
                  placeholder="0"
                  min={0}
                  value={minPrice}
                  onChange={(e) => handleMinInputChange(e.target.value)}
                  onBlur={handleInputBlur}
                  className="w-full pl-6 pr-2 py-1.5 bg-background border border-border rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-primary/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
              </div>
              <span className="text-muted-foreground text-xs font-medium">to</span>
              <div className="relative flex-1">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground text-xs">$</span>
                <input
                  id={`${idPrefix}-max-price`}
                  type="number"
                  placeholder={String(sliderMax)}
                  min={0}
                  value={maxPrice}
                  onChange={(e) => handleMaxInputChange(e.target.value)}
                  onBlur={handleInputBlur}
                  className="w-full pl-6 pr-2 py-1.5 bg-background border border-border rounded-lg text-xs focus:outline-none focus:ring-1 focus:ring-primary/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                />
              </div>
            </div>
          </form>
        </div>

        {/* Categories Facet (shown during search when showCategoryFilter is true and multiple categories exist) */}
        {showCategoryFilter && categoryFacets && categoryFacets.length > 1 && (() => {
          const isCategoriesExpanded = expandedSections['__categories'] ?? false;
          const hasMore = categoryFacets.length > 5;
          const visibleCategories = isCategoriesExpanded ? categoryFacets : categoryFacets.slice(0, 5);

          return (
            <div className="py-4">
              <h4 className="font-medium text-sm mb-2.5">Categories</h4>
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1.5 custom-scrollbar">
                {visibleCategories.map((cat) => {
                  const isChecked = selectedCategorySlug === cat.slug;

                  return (
                    <label key={cat.slug} className="flex items-center justify-between cursor-pointer group text-xs">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleCategoryToggle(cat.slug)}
                          className="rounded border-border text-primary focus:ring-primary/50 bg-background"
                        />
                        <span className="text-muted-foreground group-hover:text-foreground transition-colors">
                          {cat.name}
                        </span>
                      </div>
                      <span className="text-[11px] text-muted-foreground/60 bg-muted/60 px-2 py-0.5 rounded-full font-medium">
                        {cat.count}
                      </span>
                    </label>
                  );
                })}
              </div>

              {hasMore && (
                <button
                  type="button"
                  onClick={() => toggleSection('__categories')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:text-primary/80 mt-2 transition-colors cursor-pointer"
                >
                  {isCategoriesExpanded ? (
                    <>
                      <span>Show less</span>
                      <ChevronUp className="w-3 h-3" />
                    </>
                  ) : (
                    <>
                      <span>+ Show more ({categoryFacets.length - 5})</span>
                      <ChevronDown className="w-3 h-3" />
                    </>
                  )}
                </button>
              )}
            </div>
          );
        })()}

        {/* Dynamic Attributes Facets (Revealed when a category is active or on category page) */}
        {shouldShowFacets && facets && Object.entries(facets).map(([key, values]: [string, string[]]) => {
          const isChecked = (val: string) =>
            Array.isArray(selectedAttributes[key])
              ? selectedAttributes[key].includes(val)
              : selectedAttributes[key] === val;

          const hasCheckedOutsideTop5 = values.slice(5).some((v) => isChecked(v));
          const isExpanded = expandedSections[key] ?? hasCheckedOutsideTop5;
          const hasMore = values.length > 5;
          const visibleValues = isExpanded ? values : values.slice(0, 5);

          return (
            <div key={key} className="py-4">
              <h4 className="font-medium text-sm mb-2.5">{key}</h4>
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1.5 custom-scrollbar">
                {visibleValues.map((val: string) => {
                  const checked = isChecked(val);

                  return (
                    <label key={val} className="flex items-center gap-2 cursor-pointer group text-xs">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleAttributeToggle(key, val)}
                        className="rounded border-border text-primary focus:ring-primary/50 bg-background"
                      />
                      <span className="text-muted-foreground group-hover:text-foreground transition-colors">{val}</span>
                    </label>
                  );
                })}
              </div>

              {hasMore && (
                <button
                  type="button"
                  onClick={() => toggleSection(key)}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:text-primary/80 mt-2 transition-colors cursor-pointer"
                >
                  {isExpanded ? (
                    <>
                      <span>Show less</span>
                      <ChevronUp className="w-3 h-3" />
                    </>
                  ) : (
                    <>
                      <span>+ Show more ({values.length - 5})</span>
                      <ChevronDown className="w-3 h-3" />
                    </>
                  )}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

export function FilterSidebar({
  facets,
  categoryFacets = [],
  forceShowFacets = false,
  priceRange,
  showCategoryFilter = true,
}: FilterSidebarProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [isPending, startTransition] = useTransition();

  // Dynamic bounds derived from backend catalog aggregations with Smart Milestone Snapping
  const sliderMin = 0;
  const sliderMax = computeSmartMaxPrice(priceRange?.max);
  const rangeSpan = sliderMax - sliderMin;
  const sliderStep =
    rangeSpan <= 100 ? 1 :
    rangeSpan <= 500 ? 5 :
    rangeSpan <= 2000 ? 10 : 25;

  // URL-initialized price states
  const initialMinParam = searchParams.get('minPrice') || '';
  const initialMaxParam = searchParams.get('maxPrice') || '';

  const [minPrice, setMinPrice] = useState(initialMinParam);
  const [maxPrice, setMaxPrice] = useState(initialMaxParam);

  const [sliderValues, setSliderValues] = useState<number[]>(() => {
    const minVal = initialMinParam ? Math.max(sliderMin, Number(initialMinParam)) : sliderMin;
    const maxVal = initialMaxParam ? Math.min(sliderMax, Number(initialMaxParam)) : sliderMax;
    return [isNaN(minVal) ? sliderMin : minVal, isNaN(maxVal) ? sliderMax : maxVal];
  });

  const isInputActiveRef = useRef(false);

  // Sync state if URL or dynamic priceRange changes externally (e.g. browser back/forward, Reset All)
  useEffect(() => {
    if (isInputActiveRef.current) return;

    const urlMin = searchParams.get('minPrice') || '';
    const urlMax = searchParams.get('maxPrice') || '';

    setMinPrice(urlMin);
    setMaxPrice(urlMax);

    const numMin = urlMin ? Math.max(sliderMin, Number(urlMin)) : sliderMin;
    const numMax = urlMax ? Math.min(sliderMax, Number(urlMax)) : sliderMax;
    setSliderValues([isNaN(numMin) ? sliderMin : numMin, isNaN(numMax) ? sliderMax : numMax]);
  }, [searchParams, sliderMin, sliderMax]);

  // Optimistic local state for category slug selection
  const [selectedCategorySlug, setSelectedCategorySlug] = useState(searchParams.get('categorySlug') || '');
  useEffect(() => {
    setSelectedCategorySlug(searchParams.get('categorySlug') || '');
  }, [searchParams]);

  // Optimistic local state for attribute checkboxes (0ms instant toggle)
  const [selectedAttributes, setSelectedAttributes] = useState<Record<string, string[]>>(() => {
    const raw = searchParams.get('attributes');
    if (!raw) return {};
    try {
      return JSON.parse(raw);
    } catch {
      return {};
    }
  });

  useEffect(() => {
    const raw = searchParams.get('attributes');
    if (!raw) {
      setSelectedAttributes({});
      return;
    }
    try {
      setSelectedAttributes(JSON.parse(raw));
    } catch {
      setSelectedAttributes({});
    }
  }, [searchParams]);

  const commitPrice = (newMin: string, newMax: string) => {
    let finalMin = newMin.trim();
    let finalMax = newMax.trim();

    // Auto-swap if both are numeric and min > max
    if (finalMin && finalMax) {
      const nMin = Number(finalMin);
      const nMax = Number(finalMax);
      if (!isNaN(nMin) && !isNaN(nMax) && nMin > nMax) {
        finalMin = String(nMax);
        finalMax = String(nMin);
        setMinPrice(finalMin);
        setMaxPrice(finalMax);
        setSliderValues([Math.max(sliderMin, nMax), Math.min(sliderMax, nMin)]);
      }
    }

    const currentMin = searchParams.get('minPrice') || '';
    const currentMax = searchParams.get('maxPrice') || '';

    if (finalMin === currentMin && finalMax === currentMax) {
      return;
    }

    const params = new URLSearchParams(searchParams.toString());
    const numMin = Number(finalMin);
    if (finalMin && !isNaN(numMin) && numMin > sliderMin) {
      params.set('minPrice', finalMin);
    } else {
      params.delete('minPrice');
    }

    if (finalMax) {
      params.set('maxPrice', finalMax);
    } else {
      params.delete('maxPrice');
    }

    params.delete('page');

    startTransition(() => {
      router.push(`?${params.toString()}`, { scroll: false });
    });
  };

  // Slider dragging: update UI live without triggering network/router requests
  const handleSliderChange = (vals: number[]) => {
    const [minVal, maxVal] = vals;
    setSliderValues([minVal, maxVal]);
    setMinPrice(minVal > sliderMin ? String(minVal) : '');
    setMaxPrice(maxVal < sliderMax ? String(maxVal) : '');
  };

  // Slider released: commit to URL
  const handleSliderCommit = (vals: number[]) => {
    const [minVal, maxVal] = vals;
    const minStr = minVal > sliderMin ? String(minVal) : '';
    const maxStr = maxVal < sliderMax ? String(maxVal) : '';
    commitPrice(minStr, maxStr);
  };

  // Min input typing: smooth, focus never stolen
  const handleMinInputChange = (val: string) => {
    isInputActiveRef.current = true;
    setMinPrice(val);
    const num = Number(val);
    if (val !== '' && !isNaN(num) && num >= 0) {
      setSliderValues([Math.min(Math.max(sliderMin, num), sliderValues[1]), sliderValues[1]]);
    } else if (val === '') {
      setSliderValues([sliderMin, sliderValues[1]]);
    }
  };

  // Max input typing: smooth, focus never stolen
  const handleMaxInputChange = (val: string) => {
    isInputActiveRef.current = true;
    setMaxPrice(val);
    const num = Number(val);
    if (val !== '' && !isNaN(num) && num >= 0) {
      setSliderValues([sliderValues[0], Math.max(Math.min(sliderMax, num), sliderValues[0])]);
    } else if (val === '') {
      setSliderValues([sliderValues[0], sliderMax]);
    }
  };

  const handleInputBlur = () => {
    isInputActiveRef.current = false;
    commitPrice(minPrice, maxPrice);
  };

  const handlePriceSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    isInputActiveRef.current = false;
    commitPrice(minPrice, maxPrice);
  };

  const handleClearPrice = () => {
    isInputActiveRef.current = false;
    setMinPrice('');
    setMaxPrice('');
    setSliderValues([sliderMin, sliderMax]);
    commitPrice('', '');
  };

  const handleAttributeToggle = (key: string, val: string) => {
    const newAttrs = { ...selectedAttributes };
    const current = newAttrs[key];
    let arr = Array.isArray(current) ? [...current] : current ? [current] : [];

    if (arr.includes(val)) {
      arr = arr.filter(v => v !== val);
    } else {
      arr.push(val);
    }

    if (arr.length === 0) delete newAttrs[key];
    else newAttrs[key] = arr;

    // 1. Instant optimistic update for 0ms checkbox toggle
    setSelectedAttributes(newAttrs);

    // 2. Non-blocking background route push via startTransition
    const params = new URLSearchParams(searchParams.toString());
    if (Object.keys(newAttrs).length > 0) {
      params.set('attributes', JSON.stringify(newAttrs));
    } else {
      params.delete('attributes');
    }
    
    params.delete('page');
    startTransition(() => {
      router.push(`?${params.toString()}`, { scroll: false });
    });
  };

  const handleCategoryToggle = (slug: string) => {
    const isCurrentlyChecked = selectedCategorySlug === slug;
    const newCategorySlug = isCurrentlyChecked ? '' : slug;

    // 1. Instant optimistic update
    setSelectedCategorySlug(newCategorySlug);
    setSelectedAttributes({}); // Reset attribute filters when switching category

    // 2. Non-blocking background route push via startTransition
    const params = new URLSearchParams(searchParams.toString());
    if (newCategorySlug) {
      params.set('categorySlug', newCategorySlug);
    } else {
      params.delete('categorySlug');
    }
    params.delete('attributes');
    params.delete('page');

    startTransition(() => {
      router.push(`?${params.toString()}`, { scroll: false });
    });
  };

  const handleReset = () => {
    isInputActiveRef.current = false;
    setSelectedAttributes({});
    setSelectedCategorySlug('');
    setMinPrice('');
    setMaxPrice('');
    setSliderValues([sliderMin, sliderMax]);

    const params = new URLSearchParams(searchParams.toString());
    params.delete('minPrice');
    params.delete('maxPrice');
    params.delete('attributes');
    params.delete('categorySlug');
    params.delete('page');
    
    startTransition(() => {
      router.push(`?${params.toString()}`, { scroll: false });
    });
  };

  const shouldShowFacets = forceShowFacets || !!selectedCategorySlug || searchParams.has('categoryId');

  const contentProps: FilterContentProps = {
    minPrice,
    maxPrice,
    sliderValues,
    sliderMin,
    sliderMax,
    sliderStep,
    handleSliderChange,
    handleSliderCommit,
    handleMinInputChange,
    handleMaxInputChange,
    handleInputBlur,
    handlePriceSubmit,
    handleClearPrice,
    categoryFacets,
    selectedCategorySlug,
    handleCategoryToggle,
    shouldShowFacets,
    facets,
    selectedAttributes,
    handleAttributeToggle,
    handleReset,
    isPending,
    showCategoryFilter,
  };

  const [isMobileOpen, setIsMobileOpen] = useState(false);

  const activeAttributeCount = Object.values(selectedAttributes).reduce(
    (acc, curr) => acc + (Array.isArray(curr) ? curr.length : 1),
    0
  );
  const hasPriceFilter =
    (!!minPrice && Number(minPrice) > sliderMin) ||
    !!maxPrice ||
    sliderValues[0] > sliderMin ||
    sliderValues[1] < sliderMax;
  const activeFilterCount =
    (showCategoryFilter && selectedCategorySlug ? 1 : 0) +
    (hasPriceFilter ? 1 : 0) +
    activeAttributeCount;

  return (
    <>
      {/* Mobile Filter Sheet */}
      <div className="md:hidden w-full mb-4">
        <Sheet open={isMobileOpen} onOpenChange={setIsMobileOpen}>
          <SheetTrigger className="inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 border border-border bg-background hover:bg-accent hover:text-accent-foreground h-10 px-4 py-2 w-full shadow-xs cursor-pointer">
            <Filter className="w-4 h-4 text-muted-foreground" />
            <span>Filters</span>
            {activeFilterCount > 0 && (
              <span className="ml-1 px-2 py-0.5 text-xs bg-primary text-primary-foreground rounded-full font-semibold">
                {activeFilterCount}
              </span>
            )}
          </SheetTrigger>
          <SheetContent
            side="left"
            showCloseButton={false}
            className="w-[85vw] max-w-[340px] sm:max-w-sm p-0 flex flex-col h-full bg-background border-r border-border shadow-2xl"
          >
            {/* Native Mobile Sheet Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border/60 bg-background flex-shrink-0">
              <div className="flex items-center gap-2">
                <SheetTitle className="font-semibold text-base">Filters</SheetTitle>
                {activeFilterCount > 0 && (
                  <span className="px-2 py-0.5 text-xs bg-muted font-medium text-muted-foreground rounded-full">
                    {activeFilterCount}
                  </span>
                )}
                {isPending && (
                  <span
                    className="inline-block w-2 h-2 rounded-full bg-primary animate-pulse"
                    title="Updating products..."
                  />
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {activeFilterCount > 0 && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-xs text-muted-foreground hover:text-foreground font-medium px-2 h-7"
                    onClick={handleReset}
                  >
                    Reset All
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-foreground rounded-full h-8 w-8 cursor-pointer"
                  onClick={() => setIsMobileOpen(false)}
                >
                  <X className="w-4 h-4" />
                  <span className="sr-only">Close</span>
                </Button>
              </div>
            </div>

            {/* Scrollable Content Body with Proper Paddings */}
            <div className="flex-1 overflow-y-auto px-5 py-2 custom-scrollbar">
              <FilterContent {...contentProps} idPrefix="mobile" showHeader={false} />
            </div>

            {/* Sticky Action Footer */}
            <div className="p-4 border-t border-border/60 bg-background/95 backdrop-blur-sm flex items-center gap-3 flex-shrink-0">
              {activeFilterCount > 0 && (
                <Button
                  variant="outline"
                  className="flex-1 text-xs h-10 font-medium"
                  onClick={handleReset}
                >
                  Reset All
                </Button>
              )}
              <Button
                className="flex-1 text-xs h-10 font-medium shadow-sm cursor-pointer"
                onClick={() => setIsMobileOpen(false)}
              >
                View Results
              </Button>
            </div>
          </SheetContent>
        </Sheet>
      </div>

      {/* Desktop Sidebar */}
      <aside className="hidden md:block w-64 flex-shrink-0 sticky top-20 self-start z-10">
        <div className="max-h-[calc(100vh-6rem)] overflow-y-auto custom-scrollbar bg-card rounded-2xl border border-border/50 p-5 shadow-sm">
          <FilterContent {...contentProps} idPrefix="desktop" showHeader={true} />
        </div>
      </aside>
    </>
  );
}

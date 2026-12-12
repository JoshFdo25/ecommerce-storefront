'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

interface SortDropdownProps {
  isSearch?: boolean;
}

export function SortDropdown({ isSearch = false }: SortDropdownProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  
  const defaultSort = isSearch ? 'relevance' : 'newest';
  const currentSort = searchParams.get('sort') || defaultSort;

  const handleSort = (val: string | null) => {
    if (!val) return;
    const params = new URLSearchParams(searchParams.toString());
    if (val === 'newest' || val === 'relevance') {
      params.delete('sort');
    } else {
      params.set('sort', val);
    }
    params.set('page', '1');
    router.push(`?${params.toString()}`, { scroll: false });
  };

  return (
    <Select value={currentSort} onValueChange={handleSort}>
      <SelectTrigger className="w-[180px] h-9 text-sm bg-background border-border">
        <SelectValue placeholder="Sort by">
          {currentSort === 'price_asc' 
            ? 'Price: Low to High' 
            : currentSort === 'price_desc' 
              ? 'Price: High to Low' 
              : (isSearch ? 'Relevance' : 'Newest First')}
        </SelectValue>
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false} sideOffset={4}>
        {isSearch ? (
          <SelectItem value="relevance">Relevance</SelectItem>
        ) : (
          <SelectItem value="newest">Newest First</SelectItem>
        )}
        <SelectItem value="price_asc">Price: Low to High</SelectItem>
        <SelectItem value="price_desc">Price: High to Low</SelectItem>
      </SelectContent>
    </Select>
  );
}

'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationControlsProps {
  totalPages: number;
}

export function PaginationControls({ totalPages }: PaginationControlsProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const currentPage = Number(searchParams.get('page')) || 1;

  if (totalPages <= 1) return null;

  const handlePage = (page: number) => {
    const params = new URLSearchParams(searchParams.toString());
    if (page === 1) {
      params.delete('page');
    } else {
      params.set('page', page.toString());
    }
    router.push(`?${params.toString()}`);
  };

  return (
    <div className="mt-8 flex justify-center gap-2 items-center">
      <Button
        variant="outline"
        onClick={() => handlePage(Math.max(1, currentPage - 1))}
        disabled={currentPage === 1}
        className="flex items-center gap-2"
      >
        <ChevronLeft className="w-4 h-4" />
      </Button>

      {Array.from({ length: totalPages }).map((_, i) => {
        const p = i + 1;
        if (
          p === 1 ||
          p === totalPages ||
          (p >= currentPage - 1 && p <= currentPage + 1)
        ) {
          return (
            <Button
              key={p}
              variant={currentPage === p ? 'default' : 'outline'}
              onClick={() => handlePage(p)}
              className={currentPage === p ? 'pointer-events-none' : ''}
            >
              {p}
            </Button>
          );
        } else if (
          p === currentPage - 2 ||
          p === currentPage + 2
        ) {
          return <span key={p} className="text-muted-foreground px-1">...</span>;
        }
        return null;
      })}

      <Button
        variant="outline"
        onClick={() => handlePage(Math.min(totalPages, currentPage + 1))}
        disabled={currentPage === totalPages}
        className="flex items-center gap-2"
      >
        <ChevronRight className="w-4 h-4" />
      </Button>
    </div>
  );
}

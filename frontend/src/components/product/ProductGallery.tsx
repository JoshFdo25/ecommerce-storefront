'use client';

import { useState } from 'react';
import { ImageWithFallback } from '@/components/ui/image-with-fallback';

import { ChevronLeft, ChevronRight } from 'lucide-react';

interface ProductGalleryProps {
  images: string[] | null;
  productName: string;
}

export function ProductGallery({ images, productName }: ProductGalleryProps) {
  const [activeIndex, setActiveIndex] = useState(0);

  const imageUrls = Array.isArray(images) && images.length > 0 ? images : [''];

  const goToPrevious = () => {
    setActiveIndex((prev) => (prev === 0 ? imageUrls.length - 1 : prev - 1));
  };

  const goToNext = () => {
    setActiveIndex((prev) => (prev === imageUrls.length - 1 ? 0 : prev + 1));
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="aspect-square relative rounded-2xl overflow-hidden border border-border/60 bg-zinc-100 shadow-sm group">
        <ImageWithFallback
          src={imageUrls[activeIndex]}
          alt={productName}
          fill
          sizes="(max-width: 1024px) 100vw, 60vw"
          priority
          className="object-cover transition-opacity duration-300"
        />

        {imageUrls.length > 1 && (
          <>
            <button
              onClick={(e) => {
                e.preventDefault();
                goToPrevious();
              }}
              className="absolute left-4 top-1/2 -translate-y-1/2 bg-white/80 hover:bg-white dark:bg-black/50 dark:hover:bg-black/80 text-foreground p-2 rounded-full shadow-md backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity z-10"
              aria-label="Previous image"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <button
              onClick={(e) => {
                e.preventDefault();
                goToNext();
              }}
              className="absolute right-4 top-1/2 -translate-y-1/2 bg-white/80 hover:bg-white dark:bg-black/50 dark:hover:bg-black/80 text-foreground p-2 rounded-full shadow-md backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity z-10"
              aria-label="Next image"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </>
        )}
      </div>
      {imageUrls.length > 1 && (
        <div className="flex gap-4 overflow-x-auto p-1 pb-2 custom-scrollbar">
          {imageUrls.map((img: string, idx: number) => (
            <div
              key={idx}
              onClick={() => setActiveIndex(idx)}
              className={`relative w-24 h-24 flex-shrink-0 rounded-xl overflow-hidden border cursor-pointer transition-all ${activeIndex === idx
                  ? 'border-primary ring-2 ring-primary/50 opacity-100'
                  : 'border-border opacity-70 hover:opacity-100 hover:ring-2 hover:ring-primary/30'
                }`}
            >
              <ImageWithFallback
                src={img}
                alt={`${productName} thumbnail ${idx + 1}`}
                fill
                sizes="96px"
                className="object-cover"
                fallbackIconClassName="w-6 h-6 text-muted-foreground opacity-30"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

import Link from 'next/link';
import { formatCurrency } from '@/lib/utils';
import { ImageWithFallback } from '@/components/ui/image-with-fallback';

interface ProductCardProps {
  product: {
    id: string;
    name: string;
    slug: string;
    price: number;
    stockQuantity: number;
    images: string[] | null;
  };
}

export function ProductCard({ product }: ProductCardProps) {
  const imageUrl = Array.isArray(product.images) && product.images.length > 0
    ? product.images[0]
    : '';

  return (
    <Link href={`/product/${product.slug}`} className="group block h-full">
      <div className="border border-border/50 rounded-2xl overflow-hidden bg-card transition-all duration-300 hover:shadow-md hover:-translate-y-1 h-full flex flex-col relative">
        {product.stockQuantity > 0 && (
          <div className="absolute top-3 left-3 z-10 bg-emerald-500/10 text-emerald-600 px-2.5 py-1 rounded-full text-xs font-semibold backdrop-blur-md border border-emerald-500/20">
            In Stock
          </div>
        )}
        <div className="aspect-square relative overflow-hidden bg-zinc-100 rounded-t-2xl">
          <ImageWithFallback
            src={imageUrl}
            alt={product.name}
            fill
            sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
            loading="lazy"
            className="object-cover transition-transform duration-500 ease-out group-hover:scale-105"
          />
        </div>
        <div className="p-5 flex flex-col flex-grow justify-between">
          <div>
            <h3 className="font-semibold text-foreground line-clamp-1">{product.name}</h3>
          </div>
          <div className="mt-4 flex flex-col gap-3">
            <span className="text-xl font-bold text-zinc-900 dark:text-white">
              {formatCurrency(product.price)}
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

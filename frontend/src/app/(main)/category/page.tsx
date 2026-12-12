import Link from 'next/link';
import { ChevronRight, ArrowRight, Layers, Tag } from 'lucide-react';
import { ImageWithFallback } from '@/components/ui/image-with-fallback';

interface Category {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  imageUrl?: string | null;
  productCount?: number;
}

export const metadata = {
  title: 'All Categories | Acme Store',
  description: 'Explore our complete catalog by department, hardware, and specialty categories.',
};

export default async function CategoriesPage() {
  const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/catalog/categories`, {
    next: { tags: ['categories', 'catalog'] },
  });

  const categories: Category[] = res.ok ? await res.json() : [];

  // Group into parent categories and children
  const parentCategories = categories.filter((c) => !c.parentId);
  const childCategories = categories.filter((c) => c.parentId);

  const getSubcategories = (parentId: string) => {
    return childCategories.filter((c) => c.parentId === parentId);
  };

  return (
    <div className="min-h-screen bg-zinc-50/50 dark:bg-background pb-20">
      {/* Header & Breadcrumbs */}
      <div className="bg-background border-b border-border/40">
        <div className="max-w-7xl mx-auto px-4 py-8">
          <nav className="flex items-center text-sm text-muted-foreground mb-4">
            <Link href="/" className="hover:text-primary transition-colors">
              Home
            </Link>
            <ChevronRight className="w-4 h-4 mx-1" />
            <span className="text-foreground font-medium">Categories</span>
          </nav>
          <div className="flex items-center gap-3">
            <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
              <Layers className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-3xl lg:text-4xl font-extrabold tracking-tight text-foreground">
                All Categories
              </h1>
              <p className="text-muted-foreground mt-1 text-sm md:text-base">
                Browse our curated departments and discover top-tier gear.
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content Grid */}
      <div className="max-w-7xl mx-auto px-4 py-10">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
          {parentCategories.map((parent) => {
            const subcategories = getSubcategories(parent.id);

            return (
              <div
                key={parent.id}
                className="group flex flex-col bg-card border border-border/60 hover:border-border rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition-all duration-300"
              >
                {/* Visual Category Banner / Image */}
                <div className="h-44 relative bg-zinc-100 dark:bg-zinc-800/50 overflow-hidden">
                  {parent.imageUrl ? (
                    <ImageWithFallback
                      src={parent.imageUrl}
                      alt={parent.name}
                      fill
                      sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
                      className="object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-primary/10 via-background to-secondary/20">
                      <Layers className="w-12 h-12 text-primary/40" />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-background/90 via-background/30 to-transparent" />
                  <div className="absolute bottom-4 left-5 right-5">
                    <h2 className="text-xl font-bold text-foreground drop-shadow-sm">
                      {parent.name}
                    </h2>
                    <span className="text-xs text-muted-foreground font-medium">
                      {subcategories.length > 0
                        ? `${subcategories.length} ${subcategories.length === 1 ? 'subcategory' : 'subcategories'}${(parent.productCount ?? 0) > 0 ? ` · ${parent.productCount} products` : ''}`
                        : (parent.productCount ?? 0) > 0
                        ? `${parent.productCount} products`
                        : 'Direct collection'}
                    </span>
                  </div>
                </div>

                {/* Subcategories List */}
                <div className="p-5 flex-1 flex flex-col justify-between">
                  {subcategories.length > 0 ? (
                    <div className="space-y-1 mb-6">
                      <p className="text-xs uppercase font-semibold text-muted-foreground tracking-wider mb-2">
                        Subcategories
                      </p>
                      <ul className="divide-y divide-border/40">
                        {subcategories.map((sub) => (
                          <li key={sub.id}>
                            <Link
                              href={`/category/${sub.slug}`}
                              className="py-2.5 flex items-center justify-between text-sm text-foreground/80 hover:text-primary transition-colors group/item"
                            >
                              <span className="font-medium">{sub.name}</span>
                              <div className="flex items-center gap-2">
                                {(sub.productCount ?? 0) > 0 && (
                                  <span className="text-[11px] text-muted-foreground bg-muted px-2 py-0.5 rounded-full font-medium">
                                    {sub.productCount}
                                  </span>
                                )}
                                <ChevronRight className="w-4 h-4 text-muted-foreground group-hover/item:text-primary group-hover/item:translate-x-0.5 transition-all" />
                              </div>
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground py-4 mb-4">
                      <Tag className="w-4 h-4" />
                      <span>Direct collection of products</span>
                    </div>
                  )}

                  {/* View All Button */}
                  <Link
                    href={`/category/${parent.slug}`}
                    className="w-full mt-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-secondary hover:bg-primary hover:text-primary-foreground text-sm font-semibold transition-all duration-200"
                  >
                    <span>Browse All {parent.name}</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>

        {parentCategories.length === 0 && (
          <div className="py-20 text-center bg-card border border-border/50 rounded-2xl">
            <Layers className="w-12 h-12 text-muted-foreground mx-auto mb-3 opacity-50" />
            <h2 className="text-lg font-semibold">No categories found</h2>
            <p className="text-sm text-muted-foreground mt-1">Check back later for new inventory.</p>
          </div>
        )}
      </div>
    </div>
  );
}

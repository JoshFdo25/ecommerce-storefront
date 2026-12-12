import { notFound } from 'next/navigation';
import { Metadata } from 'next';
import DOMPurify from 'isomorphic-dompurify';
import { formatCurrency } from '@/lib/utils';
import { AddToCartButton } from '@/components/product/AddToCartButton';
import { ProductGallery } from '@/components/product/ProductGallery';
import { ProductCard } from '@/components/product/ProductCard';
import { Suspense } from 'react';
import { RelatedProductsGrid, RelatedProductsSkeleton } from '@/components/product/RelatedProductsGrid';
import { Badge } from '@/components/ui/badge';
import Link from 'next/link';
import { ChevronRight, Truck, RotateCcw, ShieldCheck } from 'lucide-react';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';

interface PageProps {
  params: Promise<{
    slug: string;
  }>;
}

// Fetch function to get product by slug directly from Node.js backend
async function getProduct(slug: string) {
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/catalog/products/${encodeURIComponent(slug)}`, {
      next: { tags: ['products', `product-${slug}`] }, // Managed by on-demand webhook
    });

    if (!res.ok) {
      if (res.status === 404) return null;
      throw new Error('Failed to fetch product');
    }

    return res.json();
  } catch (error) {
    console.error('Error fetching product:', error);
    return null;
  }
}

export async function generateStaticParams() {
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/catalog/products/slugs/popular`);
    if (!res.ok) return [];
    
    const products = await res.json();
    return products.map((product: { slug: string }) => ({
      slug: product.slug,
    }));
  } catch (error) {
    console.error('Error fetching popular slugs for SSG:', error);
    return [];
  }
}

// Generate SEO Metadata
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProduct(slug);

  if (!product) {
    return {
      title: 'Product Not Found',
    };
  }

  return {
    title: `${product.name} | E-Commerce Storefront`,
    description: product.description
      ? product.description.replace(/<[^>]*>?/gm, '').substring(0, 160)
      : 'View our amazing products.',
    openGraph: {
      title: product.name,
      description: product.description ? product.description.replace(/<[^>]*>?/gm, '').substring(0, 160) : '',
      images: Array.isArray(product.images) && product.images.length > 0 ? [{ url: product.images[0] }] : [],
    },
  };
}

export default async function ProductDetailsPage({ params }: PageProps) {
  const { slug } = await params;
  const product = await getProduct(slug);

  if (!product) {
    notFound();
  }

  // Safely sanitize the HTML using isomorphic-dompurify (works in Node.js)
  // We replace &nbsp; with normal spaces because some rich text editors inject them aggressively, breaking text wrap
  const rawDescription = product.description
    ? product.description.replace(/&nbsp;/g, ' ')
    : '<p>No description available.</p>';
  const sanitizedDescription = DOMPurify.sanitize(rawDescription);

  // Extract up to 3 keys from attributes for Quick Specs
  const quickSpecs = product.attributes ? Object.entries(product.attributes).slice(0, 3) : [];

  return (
    <div className="min-h-screen bg-zinc-50/50 dark:bg-background pb-20">
      {/* Top Header & Breadcrumbs */}
      <div className="bg-background border-b border-border/40">
        <div className="max-w-7xl mx-auto px-4 py-4">
          <nav className="flex items-center text-sm text-muted-foreground flex-wrap gap-y-1">
            <Link href="/" className="hover:text-primary transition-colors">Home</Link>
            <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
            <Link href="/category" className="hover:text-primary transition-colors">Categories</Link>
            {product.parent_category_name && product.parent_category_slug && (
              <>
                <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
                <Link href={`/category/${product.parent_category_slug}`} className="hover:text-primary transition-colors">
                  {product.parent_category_name}
                </Link>
              </>
            )}
            {product.category_name && product.category_slug && (
              <>
                <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
                <Link href={`/category/${product.category_slug}`} className="hover:text-primary transition-colors">
                  {product.category_name}
                </Link>
              </>
            )}
            <ChevronRight className="w-4 h-4 mx-1 shrink-0" />
            <span className="text-foreground font-medium line-clamp-1">{product.name}</span>
          </nav>
        </div>
      </div>

      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-12">
          {/* Left Column: Product Images (6 cols) */}
          <div className="lg:col-span-6 flex flex-col gap-6">
            <ProductGallery images={product.images} productName={product.name} />
          </div>

          {/* Right Column: Product Info & Actions (6 cols) */}
          <div className="lg:col-span-6 flex flex-col">
            {product.category_name && (
              <span className="text-sm font-semibold tracking-wider uppercase text-muted-foreground mb-3">
                {product.category_name}
              </span>
            )}
            <h1 className="text-3xl lg:text-4xl font-extrabold tracking-tight text-foreground mb-4 leading-tight">
              {product.name}
            </h1>

            <div className="flex flex-col mb-6">
              <div className="text-3xl font-bold text-zinc-900 dark:text-white">
                {formatCurrency(product.price)}
              </div>
              <span className="text-sm text-muted-foreground mt-1">Shipping calculated at checkout</span>
            </div>

            <div className="flex items-center gap-2 mb-6">
              {product.stock_quantity > 0 ? (
                <>
                  <span className="relative flex h-3 w-3">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-3 w-3 bg-emerald-500"></span>
                  </span>
                  <span className="text-sm font-medium text-emerald-600 dark:text-emerald-400">
                    In Stock & Ready to Ship
                  </span>
                </>
              ) : (
                <span className="text-sm font-medium text-destructive">
                  Out of Stock
                </span>
              )}
            </div>

            {/* Quick Specs Badges */}
            {quickSpecs.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-8">
                {quickSpecs.map(([key, value]) => (
                  <Badge key={key} variant="secondary" className="font-medium bg-muted/60 text-muted-foreground hover:bg-muted/80">
                    <span className="opacity-70 mr-1">{key}:</span> {String(value)}
                  </Badge>
                ))}
              </div>
            )}

            <div className="mb-8">
              <div
                className="prose prose-zinc prose-sm sm:prose-base dark:prose-invert max-w-none text-muted-foreground leading-relaxed"
                dangerouslySetInnerHTML={{ __html: sanitizedDescription }}
              />
            </div>

            <div className="sticky bottom-0 z-20 md:static md:z-auto bg-background/80 md:bg-transparent backdrop-blur-md md:backdrop-blur-none border-t border-border/60 md:border-t-0 p-4 md:p-0 -mx-4 md:mx-0">
              <AddToCartButton product={product} />
            </div>

            {/* Trust / Value Props Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-10 py-6 border-y border-border/60">
              <div className="flex flex-col items-center text-center gap-2">
                <Truck className="w-6 h-6 text-muted-foreground" />
                <div className="text-sm font-medium">Free Shipping</div>
                <div className="text-xs text-muted-foreground">Orders over $100</div>
              </div>
              <div className="flex flex-col items-center text-center gap-2">
                <RotateCcw className="w-6 h-6 text-muted-foreground" />
                <div className="text-sm font-medium">30-Day Guarantee</div>
                <div className="text-xs text-muted-foreground">Hassle-free returns</div>
              </div>
              <div className="flex flex-col items-center text-center gap-2">
                <ShieldCheck className="w-6 h-6 text-muted-foreground" />
                <div className="text-sm font-medium">2-Year Warranty</div>
                <div className="text-xs text-muted-foreground">Full coverage</div>
              </div>
            </div>

            {/* Specifications Accordion */}
            <Accordion className="w-full">
              <AccordionItem value="item-1">
                <AccordionTrigger className="text-base font-medium">Product Specifications</AccordionTrigger>
                <AccordionContent className="text-muted-foreground leading-relaxed">
                  {product.attributes && Object.keys(product.attributes).length > 0 ? (
                    <div className="flex flex-col gap-3 py-2">
                      {Object.entries(product.attributes).map(([key, value]) => (
                        <div key={key} className="grid grid-cols-3 border-b border-border/40 pb-2 last:border-0 last:pb-0">
                          <span className="font-medium text-foreground">{key}</span>
                          <span className="col-span-2 text-muted-foreground">{String(value)}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    "Engineered with premium materials for durability and performance. Designed to meet the highest standards of quality assurance."
                  )}
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="item-2">
                <AccordionTrigger className="text-base font-medium">Shipping & Delivery</AccordionTrigger>
                <AccordionContent className="text-muted-foreground leading-relaxed">
                  Orders are processed within 24 hours. Standard shipping takes 3-5 business days. Express options available at checkout.
                </AccordionContent>
              </AccordionItem>
              <AccordionItem value="item-3">
                <AccordionTrigger className="text-base font-medium">Care Instructions</AccordionTrigger>
                <AccordionContent className="text-muted-foreground leading-relaxed">
                  Wipe clean with a damp cloth. Do not use harsh chemicals or abrasives. Store in a cool, dry place when not in use.
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </div>
        </div>

        {/* You Might Also Like Section */}
        <Suspense key={product.id} fallback={<RelatedProductsSkeleton />}>
          <RelatedProductsGrid 
            categorySlug={product.category_slug} 
            productId={product.id} 
            price={product.price} 
            attributes={product.attributes} 
          />
        </Suspense>
      </div>
    </div>
  );
}

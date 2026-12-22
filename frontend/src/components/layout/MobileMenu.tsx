'use client';

import { useState, useEffect, useMemo, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, X, ShieldCheck, ChevronDown, ChevronRight, ArrowRight, Layers, Tag } from 'lucide-react';
import Link from 'next/link';
import { Button } from '../ui/button';
import { ImageWithFallback } from '../ui/image-with-fallback';
import type { MegaMenuCategory } from './MegaMenu';

function sortByOrderThenName(a: MegaMenuCategory, b: MegaMenuCategory): number {
  const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
  if (orderDiff !== 0) return orderDiff;
  return a.name.localeCompare(b.name);
}

const emptySubscribe = () => () => {};

export function MobileMenu({ 
  categories = [], 
  isAuthenticated, 
  handleLogout,
  isStaffAuthenticated,
  staff,
  handleStaffLogout
}: {
  categories?: MegaMenuCategory[];
  isAuthenticated?: boolean;
  user?: unknown;
  handleLogout?: () => void;
  isStaffAuthenticated?: boolean;
  staff?: { role?: string } | null;
  handleStaffLogout?: () => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [expandedParentIds, setExpandedParentIds] = useState<Record<string, boolean>>({});

  const { rootCategories, childrenMap } = useMemo(() => {
    const roots = categories
      .filter((c) => !c.parentId)
      .sort(sortByOrderThenName);

    const map = new Map<string, MegaMenuCategory[]>();
    for (const cat of categories) {
      if (cat.parentId) {
        const list = map.get(cat.parentId) || [];
        list.push(cat);
        map.set(cat.parentId, list);
      }
    }
    for (const [key, list] of map.entries()) {
      map.set(key, list.sort(sortByOrderThenName));
    }

    return { rootCategories: roots, childrenMap: map };
  }, [categories]);

  const toggleParent = (id: string) => {
    setExpandedParentIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const closeMenu = () => {
    setIsOpen(false);
    setExpandedParentIds({});
  };

  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => {
      document.body.style.overflow = '';
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeMenu();
      }
    };

    const handleResize = () => {
      if (window.innerWidth >= 768) {
        closeMenu();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleResize);
    };
  }, [isOpen]);

  const itemVariants = {
    closed: { opacity: 0, y: 16 },
    open: { opacity: 1, y: 0, transition: { type: 'spring' as const, stiffness: 300, damping: 24 } }
  };

  return (
    <>
      {/* Open Trigger Button */}
      <Button 
        variant="ghost" 
        size="icon" 
        className="md:hidden relative"
        onClick={() => setIsOpen(true)}
        aria-label="Open menu"
        aria-expanded={isOpen}
      >
        <Menu className="h-5 w-5" />
        <span className="sr-only">Open menu</span>
      </Button>

      {/* Fullscreen Overlay portaled to document.body to escape Header's backdrop-blur containing block */}
      {mounted && createPortal(
        <AnimatePresence>
          {isOpen && (
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-label="Mobile navigation"
              className="fixed inset-0 z-[100] md:hidden bg-background/95 backdrop-blur-3xl flex flex-col overflow-hidden"
              initial={{ clipPath: 'circle(0% at calc(100% - 32px) 32px)' }}
              animate={{ clipPath: 'circle(150% at calc(100% - 32px) 32px)' }}
              exit={{ clipPath: 'circle(0% at calc(100% - 32px) 32px)' }}
              transition={{ type: 'spring', stiffness: 200, damping: 30 }}
            >
              {/* Top Bar aligned with Header height (h-16 px-4) for pixel-aligned Close button */}
              <div className="flex h-16 w-full shrink-0 items-center justify-between border-b border-border/40 px-4">
                <Link
                  href="/"
                  onClick={closeMenu}
                  className="font-bold text-xl tracking-tight text-foreground"
                >
                  Acme Store
                </Link>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={closeMenu}
                  aria-label="Close menu"
                >
                  <motion.div
                    initial={{ rotate: -90, opacity: 0 }}
                    animate={{ rotate: 0, opacity: 1 }}
                    exit={{ rotate: 90, opacity: 0 }}
                    transition={{ duration: 0.15 }}
                  >
                    <X className="h-5 w-5" />
                  </motion.div>
                  <span className="sr-only">Close menu</span>
                </Button>
              </div>

              {/* Scrollable Menu Body */}
              <div className="flex-1 overflow-y-auto px-6 py-6 pb-12">
                <div className="w-full max-w-md mx-auto">
                  {/* Menu Items Container with Stagger */}
                  <motion.div 
                    className="flex flex-col gap-6"
                    initial="closed"
                    animate="open"
                    exit="closed"
                    variants={{
                      open: {
                        transition: { staggerChildren: 0.05, delayChildren: 0.1 }
                      },
                      closed: {
                        transition: { staggerChildren: 0.03, staggerDirection: -1 }
                      }
                    }}
                  >
                    {/* Hierarchical Categories */}
                    <div className="flex flex-col gap-2">
                      <motion.div
                        variants={itemVariants}
                        className="flex items-center justify-between mb-1"
                      >
                        <h4 className="font-semibold text-xs text-muted-foreground uppercase tracking-widest">
                          Categories
                        </h4>
                        <Link
                          href="/category"
                          onClick={closeMenu}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline"
                        >
                          <span>View All</span>
                          <ArrowRight className="w-3 h-3" />
                        </Link>
                      </motion.div>

                      {rootCategories.length === 0 ? (
                        <p className="text-sm text-muted-foreground py-2">No categories available.</p>
                      ) : (
                        <div className="flex flex-col divide-y divide-border/50">
                          {rootCategories.map((root) => {
                            const subcats = childrenMap.get(root.id) || [];
                            const hasChildren = subcats.length > 0;
                            const isExpanded = !!expandedParentIds[root.id];
                            const count = root.productCount ?? 0;

                            return (
                              <motion.div key={root.id} variants={itemVariants} className="py-1.5">
                                {hasChildren ? (
                                  <div>
                                    <button
                                      type="button"
                                      onClick={() => toggleParent(root.id)}
                                      aria-expanded={isExpanded}
                                      className="w-full flex items-center justify-between gap-3 py-2.5 text-left group cursor-pointer"
                                    >
                                      <div className="flex items-center gap-3 min-w-0">
                                        <div className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 border border-border/50 bg-muted flex items-center justify-center">
                                          {root.imageUrl ? (
                                            <ImageWithFallback
                                              src={root.imageUrl}
                                              alt={root.name}
                                              fill
                                              sizes="40px"
                                              className="object-cover"
                                              fallbackIconClassName="w-4 h-4 text-muted-foreground opacity-50"
                                            />
                                          ) : (
                                            <Layers className="w-4 h-4 text-muted-foreground" />
                                          )}
                                        </div>
                                        <div className="min-w-0">
                                          <span className="text-lg font-bold text-foreground group-hover:text-primary transition-colors block truncate">
                                            {root.name}
                                          </span>
                                          <span className="text-xs text-muted-foreground block">
                                            {subcats.length} {subcats.length === 1 ? 'subcategory' : 'subcategories'}
                                            {count > 0 ? ` · ${count} ${count === 1 ? 'item' : 'items'}` : ''}
                                          </span>
                                        </div>
                                      </div>
                                      <ChevronDown
                                        className={`w-5 h-5 text-muted-foreground shrink-0 transition-transform duration-200 ${
                                          isExpanded ? 'rotate-180 text-foreground' : ''
                                        }`}
                                      />
                                    </button>

                                    <AnimatePresence initial={false}>
                                      {isExpanded && (
                                        <motion.div
                                          initial={{ height: 0, opacity: 0 }}
                                          animate={{ height: 'auto', opacity: 1 }}
                                          exit={{ height: 0, opacity: 0 }}
                                          transition={{ duration: 0.2, ease: 'easeOut' }}
                                          className="overflow-hidden"
                                        >
                                          <div className="pl-5 ml-5 border-l border-border/70 pb-2 pt-1 flex flex-col gap-1">
                                            <Link
                                              href={`/category/${root.slug}`}
                                              onClick={closeMenu}
                                              className="flex items-center justify-between py-2 px-2.5 rounded-lg text-sm font-semibold text-primary hover:bg-primary/10 transition-colors"
                                            >
                                              <span>Browse All {root.name}</span>
                                              <ArrowRight className="w-3.5 h-3.5" />
                                            </Link>
                                            {subcats.map((sub) => {
                                              const subCount = sub.productCount ?? 0;
                                              return (
                                                <Link
                                                  key={sub.id}
                                                  href={`/category/${sub.slug}`}
                                                  onClick={closeMenu}
                                                  className="flex items-center justify-between gap-2 py-2 px-2.5 rounded-lg text-sm font-medium text-foreground/85 hover:text-foreground hover:bg-accent/60 transition-colors"
                                                >
                                                  <div className="flex items-center gap-2.5 min-w-0">
                                                    <div className="relative w-7 h-7 rounded-md overflow-hidden shrink-0 border border-border/50 bg-muted flex items-center justify-center">
                                                      {sub.imageUrl ? (
                                                        <ImageWithFallback
                                                          src={sub.imageUrl}
                                                          alt={sub.name}
                                                          fill
                                                          sizes="28px"
                                                          className="object-cover"
                                                          fallbackIconClassName="w-3.5 h-3.5 text-muted-foreground opacity-50"
                                                        />
                                                      ) : (
                                                        <Tag className="w-3.5 h-3.5 text-muted-foreground" />
                                                      )}
                                                    </div>
                                                    <span className="truncate">{sub.name}</span>
                                                  </div>
                                                  {subCount > 0 && (
                                                    <span className="text-xs text-muted-foreground shrink-0">
                                                      {subCount}
                                                    </span>
                                                  )}
                                                </Link>
                                              );
                                            })}
                                          </div>
                                        </motion.div>
                                      )}
                                    </AnimatePresence>
                                  </div>
                                ) : (
                                  <Link
                                    href={`/category/${root.slug}`}
                                    onClick={closeMenu}
                                    className="w-full flex items-center justify-between gap-3 py-2.5 group"
                                  >
                                    <div className="flex items-center gap-3 min-w-0">
                                      <div className="relative w-10 h-10 rounded-xl overflow-hidden shrink-0 border border-border/50 bg-muted flex items-center justify-center">
                                        {root.imageUrl ? (
                                          <ImageWithFallback
                                            src={root.imageUrl}
                                            alt={root.name}
                                            fill
                                            sizes="40px"
                                            className="object-cover"
                                            fallbackIconClassName="w-4 h-4 text-muted-foreground opacity-50"
                                          />
                                        ) : (
                                          <Tag className="w-4 h-4 text-muted-foreground" />
                                        )}
                                      </div>
                                      <div className="min-w-0">
                                        <span className="text-lg font-bold text-foreground group-hover:text-primary transition-colors block truncate">
                                          {root.name}
                                        </span>
                                        <span className="text-xs text-muted-foreground block">
                                          {count} {count === 1 ? 'item' : 'items'}
                                        </span>
                                      </div>
                                    </div>
                                    <ChevronRight className="w-4 h-4 text-muted-foreground group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0" />
                                  </Link>
                                )}
                              </motion.div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    
                    <motion.div variants={itemVariants} className="w-full h-px bg-border" />
                    
                    {/* Account / Actions */}
                    <div className="flex flex-col gap-3">
                      <motion.h4
                        variants={itemVariants}
                        className="font-semibold text-xs text-muted-foreground uppercase tracking-widest mb-1"
                      >
                        Account
                      </motion.h4>
                      {isStaffAuthenticated && staff ? (
                        <>
                          <motion.div variants={itemVariants} className="flex items-center gap-2 text-amber-600 dark:text-amber-400 font-semibold text-sm">
                            <ShieldCheck className="w-4 h-4" />
                            Staff Mode ({staff.role})
                          </motion.div>
                          <motion.div variants={itemVariants}>
                            <Link 
                              href="/staff" 
                              className="text-2xl font-bold text-foreground hover:text-primary transition-colors block py-1"
                              onClick={closeMenu}
                            >
                              Staff Portal
                            </Link>
                          </motion.div>
                          <motion.div variants={itemVariants}>
                            <button 
                              onClick={() => {
                                if (handleStaffLogout) handleStaffLogout();
                                closeMenu();
                              }}
                              className="text-2xl font-bold text-red-500 hover:text-red-600 transition-colors block text-left py-1 cursor-pointer"
                            >
                              Log out
                            </button>
                          </motion.div>
                        </>
                      ) : isAuthenticated ? (
                        <>
                          <motion.div variants={itemVariants}>
                            <Link 
                              href="/profile" 
                              className="text-2xl font-bold text-foreground hover:text-primary transition-colors block py-1"
                              onClick={closeMenu}
                            >
                              Profile
                            </Link>
                          </motion.div>
                          <motion.div variants={itemVariants}>
                            <button 
                              onClick={() => {
                                if (handleLogout) handleLogout();
                                closeMenu();
                              }}
                              className="text-2xl font-bold text-foreground hover:text-primary transition-colors block text-left py-1 cursor-pointer"
                            >
                              Log out
                            </button>
                          </motion.div>
                        </>
                      ) : (
                        <>
                          <motion.div variants={itemVariants}>
                            <Link 
                              href="/login" 
                              className="text-2xl font-bold text-foreground hover:text-primary transition-colors block py-1"
                              onClick={closeMenu}
                            >
                              Log in
                            </Link>
                          </motion.div>
                          <motion.div variants={itemVariants}>
                            <Link 
                              href="/register" 
                              className="text-2xl font-bold text-foreground hover:text-primary transition-colors block py-1"
                              onClick={closeMenu}
                            >
                              Sign up
                            </Link>
                          </motion.div>
                        </>
                      )}
                    </div>
                  </motion.div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}

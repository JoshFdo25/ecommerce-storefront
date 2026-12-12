'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ArrowRight, ChevronDown, ChevronRight, Layers, Sparkles, Tag } from 'lucide-react';
import { ImageWithFallback } from '../ui/image-with-fallback';

export interface MegaMenuCategory {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  imageUrl?: string | null;
  attributeTemplate?: string[];
  productCount?: number;
}

interface MegaMenuProps {
  categories: MegaMenuCategory[];
}

export function MegaMenu({ categories }: MegaMenuProps) {
  const pathname = usePathname();
  const [isOpen, setIsOpen] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);

  const isOpenRef = useRef(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { rootCategories, childrenMap } = useMemo(() => {
    const roots = categories
      .filter((c) => !c.parentId)
      .sort((a, b) => a.name.localeCompare(b.name));

    const map = new Map<string, MegaMenuCategory[]>();
    for (const cat of categories) {
      if (cat.parentId) {
        const list = map.get(cat.parentId) || [];
        list.push(cat);
        map.set(cat.parentId, list);
      }
    }
    for (const [key, list] of map.entries()) {
      map.set(
        key,
        list.sort((a, b) => a.name.localeCompare(b.name))
      );
    }

    return { rootCategories: roots, childrenMap: map };
  }, [categories]);

  // Compute the smartest default root category when opening the menu
  const defaultRootId = useMemo(() => {
    if (rootCategories.length === 0) return null;

    // 1. If the user is currently viewing a category page, default to its root department
    if (pathname?.startsWith('/category/')) {
      const currentSlug = pathname.replace('/category/', '').split('/')[0];
      const matched = categories.find((c) => c.slug === currentSlug);
      if (matched) {
        if (!matched.parentId) return matched.id;
        if (rootCategories.some((r) => r.id === matched.parentId)) {
          return matched.parentId;
        }
      }
    }

    // 2. Otherwise prioritize the root department with the highest product count (or children)
    const richest = [...rootCategories].sort((a, b) => {
      const countDiff = (b.productCount || 0) - (a.productCount || 0);
      if (countDiff !== 0) return countDiff;
      const aChildLen = childrenMap.get(a.id)?.length || 0;
      const bChildLen = childrenMap.get(b.id)?.length || 0;
      return bChildLen - aChildLen;
    })[0];

    return richest?.id ?? rootCategories[0].id;
  }, [rootCategories, categories, childrenMap, pathname]);

  const [activeRootId, setActiveRootId] = useState<string | null>(defaultRootId);

  // Only mount the desktop portal on >= 768px viewports so mobile pays zero DOM/image cost
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const update = () => {
      setIsDesktop(mq.matches);
      if (!mq.matches && isOpenRef.current) {
        isOpenRef.current = false;
        setIsOpen(false);
      }
    };
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const clearHoverTimer = useCallback(() => {
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
  }, []);

  const openMenu = useCallback(() => {
    clearHoverTimer();
    if (!isOpenRef.current) {
      setActiveRootId(defaultRootId);
      isOpenRef.current = true;
      setIsOpen(true);
    }
  }, [clearHoverTimer, defaultRootId]);

  const closeMenu = useCallback(() => {
    clearHoverTimer();
    if (isOpenRef.current) {
      isOpenRef.current = false;
      setIsOpen(false);
    }
  }, [clearHoverTimer]);

  const scheduleClose = useCallback(() => {
    clearHoverTimer();
    timeoutRef.current = setTimeout(() => {
      isOpenRef.current = false;
      setIsOpen(false);
    }, 120);
  }, [clearHoverTimer]);

  const toggleMenu = useCallback(() => {
    if (isOpenRef.current) {
      closeMenu();
    } else {
      openMenu();
    }
  }, [closeMenu, openMenu]);

  // Cleanup hover timer on unmount
  useEffect(() => {
    return () => clearHoverTimer();
  }, [clearHoverTimer]);

  // Close menu if route changes (e.g., browser back/forward)
  useEffect(() => {
    closeMenu();
  }, [pathname, closeMenu]);

  // Outside click & Escape key listeners (only attached while open)
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        menuRef.current &&
        !menuRef.current.contains(target)
      ) {
        closeMenu();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeMenu();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, closeMenu]);

  const resolvedActiveRootId =
    rootCategories.some((r) => r.id === activeRootId)
      ? activeRootId
      : rootCategories[0]?.id ?? null;

  return (
    <>
      {/* Trigger Button inside Header's <nav> (isolated state prevents Header re-renders) */}
      <div
        ref={triggerRef}
        className="h-full flex items-center"
        onMouseEnter={openMenu}
        onMouseLeave={scheduleClose}
      >
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls="categories-mega-menu"
          aria-haspopup="true"
          onClick={toggleMenu}
          className={`text-sm font-medium transition-colors flex items-center gap-1 h-full px-4 font-sans cursor-pointer ${
            isOpen ? 'text-primary' : 'text-muted-foreground hover:text-primary'
          }`}
        >
          Categories
          <ChevronDown
            className={`w-4 h-4 transition-transform duration-200 ease-out ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>

      {/* Portaled, kept-mounted Desktop Mega Menu (pure GPU opacity + transform, zero blur/remount jank) */}
      {isDesktop &&
        createPortal(
          <>
            {/* 1. Lightweight Scrim Overlay (z-30, below Header z-50; NO backdrop-blur for 60/120fps) */}
            <div
              aria-hidden="true"
              onClick={closeMenu}
              className={`fixed inset-0 top-16 z-30 bg-black/25 dark:bg-black/50 transition-[opacity,visibility] duration-200 ease-out will-change-[opacity] ${
                isOpen
                  ? 'opacity-100 visible pointer-events-auto'
                  : 'opacity-0 invisible pointer-events-none'
              }`}
            />

            {/* 2. Two-Pane Visual Mega Menu Dropdown (z-40, below Header z-50; solid bg-background for zero blur readback) */}
            <div
              id="categories-mega-menu"
              ref={menuRef}
              role="region"
              aria-label="Categories menu"
              aria-hidden={!isOpen}
              onMouseEnter={openMenu}
              onMouseLeave={scheduleClose}
              className={`fixed top-16 left-0 right-0 z-40 bg-background border-b border-border shadow-xl transition-[opacity,transform,visibility] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-[transform,opacity] ${
                isOpen
                  ? 'opacity-100 translate-y-0 visible pointer-events-auto'
                  : 'opacity-0 -translate-y-2 invisible pointer-events-none'
              }`}
            >
              <div className="max-w-7xl mx-auto px-4 sm:px-6">
                {rootCategories.length === 0 ? (
                  <div className="py-12 text-center text-sm text-muted-foreground">
                    No categories available yet.
                  </div>
                ) : (
                  <div className="grid grid-cols-12 min-h-[340px]">
                    {/* LEFT PANE: Root Categories Rail */}
                    <div className="col-span-4 lg:col-span-3 border-r border-border/60 py-5 pr-4 flex flex-col justify-between">
                      <div>
                        <p className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                          Departments
                        </p>
                        <ul className="space-y-1 max-h-[340px] overflow-y-auto pr-1">
                          {rootCategories.map((root) => {
                            const subcats = childrenMap.get(root.id) || [];
                            const hasChildren = subcats.length > 0;
                            const isActive = resolvedActiveRootId === root.id;
                            const count = root.productCount ?? 0;

                            return (
                              <li key={root.id}>
                                <Link
                                  href={`/category/${root.slug}`}
                                  tabIndex={isOpen ? 0 : -1}
                                  onMouseEnter={() => setActiveRootId(root.id)}
                                  onFocus={() => setActiveRootId(root.id)}
                                  onClick={closeMenu}
                                  className={`group flex items-center gap-3 px-2.5 py-2 rounded-xl transition-colors duration-150 ${
                                    isActive
                                      ? 'bg-accent text-accent-foreground shadow-xs'
                                      : 'text-foreground/80 hover:bg-accent/50 hover:text-foreground'
                                  }`}
                                >
                                  {/* Compact Category Thumbnail */}
                                  <div className="relative w-9 h-9 rounded-lg overflow-hidden shrink-0 border border-border/50 bg-muted flex items-center justify-center">
                                    {root.imageUrl ? (
                                      <ImageWithFallback
                                        src={root.imageUrl}
                                        alt={root.name}
                                        fill
                                        sizes="36px"
                                        loading="eager"
                                        decoding="async"
                                        className="object-cover"
                                        fallbackIconClassName="w-4 h-4 text-muted-foreground opacity-50"
                                      />
                                    ) : hasChildren ? (
                                      <Layers className="w-4 h-4 text-muted-foreground" />
                                    ) : (
                                      <Tag className="w-4 h-4 text-muted-foreground" />
                                    )}
                                  </div>

                                  <div className="flex-1 min-w-0">
                                    <div className="text-sm font-semibold truncate">
                                      {root.name}
                                    </div>
                                    <div className="text-[11px] text-muted-foreground truncate">
                                      {hasChildren
                                        ? `${subcats.length} ${subcats.length === 1 ? 'subcategory' : 'subcategories'}${count > 0 ? ` · ${count} items` : ''}`
                                        : count > 0
                                        ? `${count} ${count === 1 ? 'item' : 'items'}`
                                        : 'Direct collection'}
                                    </div>
                                  </div>

                                  {hasChildren && (
                                    <ChevronRight
                                      className={`w-4 h-4 shrink-0 transition-transform duration-150 ${
                                        isActive
                                          ? 'text-foreground translate-x-0.5'
                                          : 'text-muted-foreground/60'
                                      }`}
                                    />
                                  )}
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      </div>

                      {/* Pinned Directory Footer */}
                      <div className="pt-3 mt-4 border-t border-border/60">
                        <Link
                          href="/category"
                          tabIndex={isOpen ? 0 : -1}
                          onClick={closeMenu}
                          className="group flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-primary hover:bg-primary/10 transition-colors"
                        >
                          <span>View All Categories</span>
                          <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                        </Link>
                      </div>
                    </div>

                    {/* RIGHT PANE: Pre-warmed Adaptive Visual Canvases (no remount/re-decode when switching departments) */}
                    <div className="col-span-8 lg:col-span-9 py-6 pl-6 lg:pl-8 overflow-y-auto max-h-[460px]">
                      {rootCategories.map((root) => {
                        const isActive = resolvedActiveRootId === root.id;
                        const subcats = childrenMap.get(root.id) || [];

                        return (
                          <div
                            key={root.id}
                            className={
                              isActive
                                ? 'h-full flex flex-col animate-in fade-in-0 duration-150'
                                : 'hidden'
                            }
                          >
                            {subcats.length > 0 ? (
                              <>
                                {/* Department Header */}
                                <div className="flex items-center justify-between gap-4 pb-4 mb-5 border-b border-border/50">
                                  <div className="flex items-center gap-2.5 min-w-0">
                                    <h3 className="text-lg font-bold tracking-tight text-foreground truncate">
                                      {root.name}
                                    </h3>
                                    {(root.productCount ?? 0) > 0 && (
                                      <span className="text-xs font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0">
                                        {root.productCount} products
                                      </span>
                                    )}
                                  </div>
                                  <Link
                                    href={`/category/${root.slug}`}
                                    tabIndex={isOpen && isActive ? 0 : -1}
                                    onClick={closeMenu}
                                    className="group inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline shrink-0"
                                  >
                                    <span>Browse All {root.name}</span>
                                    <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                                  </Link>
                                </div>

                                {/* Visual Subcategory Cards Grid */}
                                <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 flex-1">
                                  {subcats.map((sub) => {
                                    const subCount = sub.productCount ?? 0;
                                    return (
                                      <Link
                                        key={sub.id}
                                        href={`/category/${sub.slug}`}
                                        tabIndex={isOpen && isActive ? 0 : -1}
                                        onClick={closeMenu}
                                        className="group flex flex-col rounded-xl border border-border/60 bg-card hover:border-primary/40 hover:shadow-md transition-all overflow-hidden"
                                      >
                                        <div className="relative aspect-[16/10] w-full bg-muted overflow-hidden">
                                          {sub.imageUrl ? (
                                            <ImageWithFallback
                                              src={sub.imageUrl}
                                              alt={sub.name}
                                              fill
                                              sizes="(max-width: 1024px) 30vw, 240px"
                                              loading="eager"
                                              decoding="async"
                                              className="object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                                              fallbackIconClassName="w-8 h-8 text-muted-foreground opacity-30"
                                            />
                                          ) : (
                                            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-primary/10 via-muted to-secondary/20">
                                              <Tag className="w-7 h-7 text-muted-foreground/40" />
                                            </div>
                                          )}
                                        </div>
                                        <div className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                                          <span className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors truncate">
                                            {sub.name}
                                          </span>
                                          {subCount > 0 ? (
                                            <span className="text-[11px] font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0">
                                              {subCount}
                                            </span>
                                          ) : (
                                            <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0" />
                                          )}
                                        </div>
                                      </Link>
                                    );
                                  })}

                                  {/* Department Feature Card fills empty columns when 1-2 subcategories exist */}
                                  {subcats.length <= 2 && (
                                    <Link
                                      href={`/category/${root.slug}`}
                                      tabIndex={isOpen && isActive ? 0 : -1}
                                      onClick={closeMenu}
                                      className={`group relative rounded-xl overflow-hidden border border-border/60 hover:border-primary/40 hover:shadow-md transition-all min-h-[170px] flex flex-col justify-end p-5 ${
                                        subcats.length === 1
                                          ? 'col-span-1 lg:col-span-2'
                                          : 'col-span-2 lg:col-span-1'
                                      }`}
                                    >
                                      {root.imageUrl ? (
                                        <ImageWithFallback
                                          src={root.imageUrl}
                                          alt={root.name}
                                          fill
                                          sizes="(max-width: 1024px) 45vw, 420px"
                                          loading="eager"
                                          decoding="async"
                                          className="object-cover transition-transform duration-500 ease-out group-hover:scale-105"
                                          fallbackIconClassName="w-10 h-10 text-muted-foreground opacity-30"
                                        />
                                      ) : (
                                        <div className="absolute inset-0 bg-gradient-to-br from-primary/15 via-muted to-secondary/30" />
                                      )}
                                      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-black/10" />
                                      <div className="relative z-10 text-white">
                                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/15 mb-2">
                                          <Sparkles className="w-3 h-3" />
                                          Department
                                        </span>
                                        <h4 className="text-base font-bold leading-snug">
                                          All {root.name}
                                        </h4>
                                        <p className="text-xs text-white/80 mt-0.5 inline-flex items-center gap-1">
                                          <span>Explore full collection</span>
                                          <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-1" />
                                        </p>
                                      </div>
                                    </Link>
                                  )}
                                </div>
                              </>
                            ) : (
                              /* Standalone Root Category Spotlight (no subcategories) */
                              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch h-full">
                                {/* Visual Banner */}
                                <Link
                                  href={`/category/${root.slug}`}
                                  tabIndex={isOpen && isActive ? 0 : -1}
                                  onClick={closeMenu}
                                  className="group lg:col-span-7 relative min-h-[240px] rounded-2xl overflow-hidden border border-border/60 hover:border-primary/40 hover:shadow-md transition-all flex flex-col justify-end p-6"
                                >
                                  {root.imageUrl ? (
                                    <ImageWithFallback
                                      src={root.imageUrl}
                                      alt={root.name}
                                      fill
                                      sizes="(max-width: 1024px) 60vw, 500px"
                                      loading="eager"
                                      decoding="async"
                                      className="object-cover transition-transform duration-500 ease-out group-hover:scale-105"
                                      fallbackIconClassName="w-12 h-12 text-muted-foreground opacity-30"
                                    />
                                  ) : (
                                    <div className="absolute inset-0 bg-gradient-to-br from-zinc-900 via-zinc-800 to-zinc-700 dark:from-zinc-800 dark:via-zinc-900 dark:to-black flex items-center justify-center">
                                      <Tag className="w-16 h-16 text-white/15" />
                                    </div>
                                  )}
                                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
                                  <div className="relative z-10 text-white">
                                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-white/15 mb-2">
                                      Featured Collection
                                    </span>
                                    <h3 className="text-2xl font-extrabold tracking-tight">
                                      {root.name}
                                    </h3>
                                    {(root.productCount ?? 0) > 0 && (
                                      <p className="text-xs text-white/80 mt-1">
                                        {root.productCount} products available
                                      </p>
                                    )}
                                  </div>
                                </Link>

                                {/* Contextual Details & Filter Preview */}
                                <div className="lg:col-span-5 flex flex-col justify-between py-1">
                                  <div className="space-y-4">
                                    <div>
                                      <h4 className="text-base font-bold text-foreground">
                                        Explore {root.name}
                                      </h4>
                                      <p className="text-sm text-muted-foreground mt-1 leading-relaxed">
                                        Browse our curated {root.name.toLowerCase()} lineup with instant attribute and price filtering.
                                      </p>
                                    </div>

                                    {root.attributeTemplate &&
                                      root.attributeTemplate.length > 0 && (
                                        <div>
                                          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                                            Filterable By
                                          </p>
                                          <div className="flex flex-wrap gap-1.5">
                                            {root.attributeTemplate.slice(0, 6).map((attr) => (
                                              <span
                                                key={attr}
                                                className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-medium bg-muted text-foreground/80 border border-border/50"
                                              >
                                                {attr}
                                              </span>
                                            ))}
                                          </div>
                                        </div>
                                      )}
                                  </div>

                                  <div className="pt-6">
                                    <Link
                                      href={`/category/${root.slug}`}
                                      tabIndex={isOpen && isActive ? 0 : -1}
                                      onClick={closeMenu}
                                      className="group w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-primary text-primary-foreground hover:bg-primary/90 text-sm font-semibold transition-all shadow-xs"
                                    >
                                      <span>Shop {root.name}</span>
                                      <ArrowRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
                                    </Link>
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>,
          document.body
        )}
    </>
  );
}

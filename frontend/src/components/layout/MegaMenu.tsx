'use client';

import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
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
  displayOrder?: number;
  productCount?: number;
}

interface MegaMenuProps {
  categories: MegaMenuCategory[];
}

const HOVER_INTENT_DELAY_MS = 75;
const COMPACT_SUBCATEGORY_THRESHOLD = 6;

function sortByOrderThenName(a: MegaMenuCategory, b: MegaMenuCategory): number {
  const orderDiff = (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
  if (orderDiff !== 0) return orderDiff;
  return a.name.localeCompare(b.name);
}

const subscribeDesktop = (callback: () => void) => {
  const mq = window.matchMedia('(min-width: 768px)');
  mq.addEventListener('change', callback);
  return () => mq.removeEventListener('change', callback);
};

const getDesktopSnapshot = () => window.matchMedia('(min-width: 768px)').matches;
const getServerDesktopSnapshot = () => false;

export function MegaMenu({ categories }: MegaMenuProps) {
  const pathname = usePathname();
  const isDesktop = useSyncExternalStore(
    subscribeDesktop,
    getDesktopSnapshot,
    getServerDesktopSnapshot
  );

  const [isOpen, setIsOpen] = useState(false);
  const [hasOpenedOnce, setHasOpenedOnce] = useState(false);

  const isOpenRef = useRef(false);
  const triggerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverIntentRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const railItemRefs = useRef<Array<HTMLAnchorElement | null>>([]);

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

  // Compute the smartest default root department when opening the menu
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

    // 2. Otherwise default to the first department in configured merchandising order
    return rootCategories[0].id;
  }, [rootCategories, categories, pathname]);

  const [activeRootId, setActiveRootId] = useState<string | null>(defaultRootId);

  const clearCloseTimer = useCallback(() => {
    if (closeTimeoutRef.current) {
      clearTimeout(closeTimeoutRef.current);
      closeTimeoutRef.current = null;
    }
  }, []);

  const clearHoverIntent = useCallback(() => {
    if (hoverIntentRef.current) {
      clearTimeout(hoverIntentRef.current);
      hoverIntentRef.current = null;
    }
  }, []);

  const scheduleActiveRoot = useCallback(
    (rootId: string) => {
      clearHoverIntent();
      hoverIntentRef.current = setTimeout(() => {
        setActiveRootId(rootId);
      }, HOVER_INTENT_DELAY_MS);
    },
    [clearHoverIntent]
  );

  const openMenu = useCallback(() => {
    clearCloseTimer();
    setHasOpenedOnce(true);
    if (!isOpenRef.current) {
      setActiveRootId(defaultRootId);
      isOpenRef.current = true;
      setIsOpen(true);
    }
  }, [clearCloseTimer, defaultRootId]);

  const closeMenu = useCallback(() => {
    clearCloseTimer();
    clearHoverIntent();
    if (isOpenRef.current) {
      isOpenRef.current = false;
      setIsOpen(false);
    }
  }, [clearCloseTimer, clearHoverIntent]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    clearHoverIntent();
    closeTimeoutRef.current = setTimeout(() => {
      isOpenRef.current = false;
      setIsOpen(false);
    }, 120);
  }, [clearCloseTimer, clearHoverIntent]);

  const toggleMenu = useCallback(() => {
    if (isOpenRef.current) {
      closeMenu();
    } else {
      openMenu();
    }
  }, [closeMenu, openMenu]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      clearCloseTimer();
      clearHoverIntent();
    };
  }, [clearCloseTimer, clearHoverIntent]);

  const effectiveIsOpen = isOpen && isDesktop;

  // Outside click, Escape key, and browser back/forward listeners (attached only while open)
  useEffect(() => {
    if (!effectiveIsOpen) return;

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
    window.addEventListener('popstate', closeMenu);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('popstate', closeMenu);
    };
  }, [effectiveIsOpen, closeMenu]);

  const resolvedActiveRootId = rootCategories.some((r) => r.id === activeRootId)
    ? activeRootId
    : rootCategories[0]?.id ?? null;

  const handleRailKeyDown = (e: ReactKeyboardEvent<HTMLAnchorElement>, index: number) => {
    if (rootCategories.length === 0) return;

    let nextIndex: number | null = null;
    if (e.key === 'ArrowDown') {
      nextIndex = (index + 1) % rootCategories.length;
    } else if (e.key === 'ArrowUp') {
      nextIndex = (index - 1 + rootCategories.length) % rootCategories.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = rootCategories.length - 1;
    }

    if (nextIndex !== null) {
      e.preventDefault();
      clearHoverIntent();
      const targetRoot = rootCategories[nextIndex];
      if (targetRoot) {
        setActiveRootId(targetRoot.id);
        railItemRefs.current[nextIndex]?.focus();
      }
    }
  };

  const handleRailClick = (
    e: ReactMouseEvent<HTMLAnchorElement>,
    rootId: string,
    hasChildren: boolean,
    isActive: boolean
  ) => {
    // On coarse-pointer touch tablets (>= 768px), first tap previews the department's subcategories
    // instead of navigating away immediately; tapping the active department navigates normally.
    const isCoarsePointer =
      typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

    if (isCoarsePointer && hasChildren && !isActive) {
      e.preventDefault();
      clearHoverIntent();
      setActiveRootId(rootId);
      return;
    }

    closeMenu();
  };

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
          aria-expanded={effectiveIsOpen}
          aria-controls="categories-mega-menu"
          aria-haspopup="true"
          onClick={toggleMenu}
          className={`text-sm font-medium transition-colors flex items-center gap-1 h-full px-4 font-sans cursor-pointer ${
            effectiveIsOpen ? 'text-primary' : 'text-muted-foreground hover:text-primary'
          }`}
        >
          Categories
          <ChevronDown
            className={`w-4 h-4 transition-transform duration-200 ease-out ${
              effectiveIsOpen ? 'rotate-180' : ''
            }`}
          />
        </button>
      </div>

      {/* Portaled Desktop Mega Menu shell (pure GPU opacity + transform; images mount lazily on first open) */}
      {isDesktop &&
        createPortal(
          <>
            {/* 1. Lightweight Scrim Overlay (z-30, below Header z-50; NO backdrop-blur for 60/120fps) */}
            <div
              aria-hidden="true"
              onClick={closeMenu}
              className={`fixed inset-0 top-16 z-30 bg-black/25 dark:bg-black/50 transition-[opacity,visibility] duration-200 ease-out will-change-[opacity] ${
                effectiveIsOpen
                  ? 'opacity-100 visible pointer-events-auto'
                  : 'opacity-0 invisible pointer-events-none'
              }`}
            />

            {/* 2. Two-Pane Adaptive Mega Menu Dropdown (z-40, below Header z-50) */}
            <div
              id="categories-mega-menu"
              ref={menuRef}
              role="region"
              aria-label="Categories menu"
              aria-hidden={!effectiveIsOpen}
              onMouseEnter={openMenu}
              onMouseLeave={scheduleClose}
              className={`fixed top-16 left-0 right-0 z-40 bg-background border-b border-border shadow-xl transition-[opacity,transform,visibility] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-[transform,opacity] ${
                effectiveIsOpen
                  ? 'opacity-100 translate-y-0 visible pointer-events-auto'
                  : 'opacity-0 -translate-y-2 invisible pointer-events-none'
              }`}
            >
              {hasOpenedOnce && (
                <div className="max-w-7xl mx-auto px-4 sm:px-6">
                  {rootCategories.length === 0 ? (
                    <div className="py-12 text-center text-sm text-muted-foreground">
                      No categories available yet.
                    </div>
                  ) : (
                    <div className="grid grid-cols-12 min-h-[340px]">
                      {/* LEFT PANE: Root Departments Rail */}
                      <div
                        className="col-span-4 lg:col-span-3 border-r border-border/60 py-5 pr-4 flex flex-col justify-between"
                        onMouseLeave={clearHoverIntent}
                      >
                        <div>
                          <p className="px-3 mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                            Departments
                          </p>
                          <ul className="space-y-1 max-h-[340px] overflow-y-auto pr-1">
                            {rootCategories.map((root, idx) => {
                              const subcats = childrenMap.get(root.id) || [];
                              const hasChildren = subcats.length > 0;
                              const isActive = resolvedActiveRootId === root.id;
                              const count = root.productCount ?? 0;

                              return (
                                <li key={root.id}>
                                  <Link
                                    ref={(el) => {
                                      railItemRefs.current[idx] = el;
                                    }}
                                    href={`/category/${root.slug}`}
                                    tabIndex={effectiveIsOpen ? 0 : -1}
                                    onMouseEnter={() => scheduleActiveRoot(root.id)}
                                    onFocus={() => {
                                      clearHoverIntent();
                                      setActiveRootId(root.id);
                                    }}
                                    onKeyDown={(e) => handleRailKeyDown(e, idx)}
                                    onClick={(e) => handleRailClick(e, root.id, hasChildren, isActive)}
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
                                          ? `${subcats.length} ${subcats.length === 1 ? 'subcategory' : 'subcategories'}${count > 0 ? ` · ${count} ${count === 1 ? 'item' : 'items'}` : ''}`
                                          : `${count} ${count === 1 ? 'item' : 'items'}`}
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
                            tabIndex={effectiveIsOpen ? 0 : -1}
                            onClick={closeMenu}
                            className="group flex items-center justify-between px-3 py-2 rounded-lg text-xs font-semibold text-primary hover:bg-primary/10 transition-colors"
                          >
                            <span>View All Categories</span>
                            <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                          </Link>
                        </div>
                      </div>

                      {/* RIGHT PANE: Pinned Header + Dedicated Scrollable Grid (1A + 5A) */}
                      <div className="col-span-8 lg:col-span-9 py-5 pl-6 lg:pl-8 max-h-[min(75vh,560px)] flex flex-col overflow-hidden">
                        {rootCategories.map((root) => {
                          const isActive = resolvedActiveRootId === root.id;
                          const subcats = childrenMap.get(root.id) || [];
                          const useCompactGrid = subcats.length > COMPACT_SUBCATEGORY_THRESHOLD;

                          return (
                            <div
                              key={root.id}
                              className={
                                isActive
                                  ? 'h-full min-h-0 flex flex-col animate-in fade-in-0 duration-150'
                                  : 'hidden'
                              }
                            >
                              {subcats.length > 0 ? (
                                <>
                                  {/* Pinned Department Header (never scrolls away or collides with scrollbar — 5A) */}
                                  <div className="shrink-0 flex items-center justify-between gap-4 pb-3.5 mb-4 border-b border-border/50">
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <h3 className="text-lg font-bold tracking-tight text-foreground truncate">
                                        {root.name}
                                      </h3>
                                      {(root.productCount ?? 0) > 0 && (
                                        <span className="text-xs font-medium text-muted-foreground bg-muted px-2 py-0.5 rounded-full shrink-0">
                                          {root.productCount} {root.productCount === 1 ? 'product' : 'products'}
                                        </span>
                                      )}
                                    </div>
                                    <Link
                                      href={`/category/${root.slug}`}
                                      tabIndex={effectiveIsOpen && isActive ? 0 : -1}
                                      onClick={closeMenu}
                                      className="group inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline shrink-0"
                                    >
                                      <span>Browse All {root.name}</span>
                                      <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                                    </Link>
                                  </div>

                                  {/* Dedicated Scrollable Subcategories Area (only scrolls if content exceeds 75vh/560px — 1A + 5A) */}
                                  <div className="flex-1 min-h-0 overflow-y-auto pr-2 pb-1">
                                    {useCompactGrid ? (
                                      /* Compact High-Density Grid (> 6 subcategories) */
                                      <div className="grid grid-cols-2 lg:grid-cols-3 gap-2.5 content-start">
                                        {subcats.map((sub) => {
                                          const subCount = sub.productCount ?? 0;
                                          return (
                                            <Link
                                              key={sub.id}
                                              href={`/category/${sub.slug}`}
                                              tabIndex={effectiveIsOpen && isActive ? 0 : -1}
                                              onClick={closeMenu}
                                              className="group flex items-center gap-3 p-2.5 rounded-xl border border-border/60 bg-card hover:border-primary/40 hover:bg-accent/40 transition-all"
                                            >
                                              <div className="relative w-11 h-11 rounded-lg overflow-hidden shrink-0 border border-border/50 bg-muted flex items-center justify-center">
                                                {sub.imageUrl ? (
                                                  <ImageWithFallback
                                                    src={sub.imageUrl}
                                                    alt={sub.name}
                                                    fill
                                                    sizes="44px"
                                                    loading="eager"
                                                    decoding="async"
                                                    className="object-cover transition-transform duration-300 ease-out group-hover:scale-105"
                                                    fallbackIconClassName="w-4 h-4 text-muted-foreground opacity-40"
                                                  />
                                                ) : (
                                                  <Tag className="w-4 h-4 text-muted-foreground/50" />
                                                )}
                                              </div>
                                              <div className="flex-1 min-w-0">
                                                <span className="text-sm font-semibold text-foreground group-hover:text-primary transition-colors block truncate">
                                                  {sub.name}
                                                </span>
                                                {subCount > 0 && (
                                                  <span className="text-[11px] text-muted-foreground block">
                                                    {subCount} {subCount === 1 ? 'item' : 'items'}
                                                  </span>
                                                )}
                                              </div>
                                              <ChevronRight className="w-3.5 h-3.5 text-muted-foreground/60 group-hover:text-primary group-hover:translate-x-0.5 transition-all shrink-0" />
                                            </Link>
                                          );
                                        })}
                                      </div>
                                    ) : (
                                      /* Visual Subcategory Cards Grid (1–6 subcategories; aspect-[16/9] fits 2 full rows cleanly — 1A + 3A) */
                                      <div className="grid grid-cols-2 lg:grid-cols-3 gap-3.5">
                                        {subcats.map((sub) => {
                                          const subCount = sub.productCount ?? 0;
                                          return (
                                            <Link
                                              key={sub.id}
                                              href={`/category/${sub.slug}`}
                                              tabIndex={effectiveIsOpen && isActive ? 0 : -1}
                                              onClick={closeMenu}
                                              className="group flex flex-col rounded-xl border border-border/60 bg-card hover:border-primary/40 hover:shadow-md transition-all overflow-hidden"
                                            >
                                              <div className="relative aspect-[16/9] w-full bg-muted overflow-hidden">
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
                                              <div className="px-3.5 py-2 flex items-center justify-between gap-2">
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
                                            tabIndex={effectiveIsOpen && isActive ? 0 : -1}
                                            onClick={closeMenu}
                                            className={`group relative rounded-xl overflow-hidden border border-border/60 hover:border-primary/40 hover:shadow-md transition-all min-h-[160px] flex flex-col justify-end p-5 ${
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
                                                <span>Browse all</span>
                                                <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-1" />
                                              </p>
                                            </div>
                                          </Link>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                </>
                              ) : (
                                /* Standalone Root Category Spotlight (no subcategories, no hardcoded description copy) */
                                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch h-full">
                                  {/* Visual Banner */}
                                  <Link
                                    href={`/category/${root.slug}`}
                                    tabIndex={effectiveIsOpen && isActive ? 0 : -1}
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
                                      <h3 className="text-2xl font-extrabold tracking-tight">
                                        {root.name}
                                      </h3>
                                      <p className="text-xs text-white/80 mt-1">
                                        {root.productCount ?? 0}{' '}
                                        {(root.productCount ?? 0) === 1 ? 'product' : 'products'} available
                                      </p>
                                    </div>
                                  </Link>

                                  {/* Contextual Filters & Primary CTA */}
                                  <div className="lg:col-span-5 flex flex-col justify-between py-1">
                                    <div className="space-y-4">
                                      <h4 className="text-base font-bold text-foreground">
                                        {root.name}
                                      </h4>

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
                                        tabIndex={effectiveIsOpen && isActive ? 0 : -1}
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
              )}
            </div>
          </>,
          document.body
        )}
    </>
  );
}

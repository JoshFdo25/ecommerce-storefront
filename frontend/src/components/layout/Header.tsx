'use client';

import Link from 'next/link';
import { ShoppingCart, User, ShieldCheck, LayoutDashboard } from 'lucide-react';
import { useCartStore } from '../../store/cart';
import { useAuthStore } from '../../store/auth';
import { useStaffAuthStore } from '../../store/staffAuth';
import { Button, buttonVariants } from '../ui/button';
import { Badge } from '../ui/badge';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '../ui/dropdown-menu';
import { GlobalSearch } from './GlobalSearch';
import { MobileMenu } from './MobileMenu';
import { MegaMenu, type MegaMenuCategory } from './MegaMenu';
import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { apiClient } from '@/lib/api';

export function Header({ categories = [] }: { categories?: MegaMenuCategory[] }) {
  const { items, setIsOpen, fetchCart } = useCartStore();
  const { isAuthenticated, user, logout } = useAuthStore();
  const { staff, isAuthenticated: isStaffAuthenticated, logout: staffLogout } = useStaffAuthStore();

  const [mounted, setMounted] = useState(false);
  const lastCustomerRevalidatedAtRef = useRef<number>(0);

  const handleLogout = async () => {
    await logout();
    window.location.href = '/login';
  };

  const handleStaffLogout = async () => {
    await staffLogout();
    window.location.href = '/';
  };

  useEffect(() => {
    setMounted(true);
    let cancelled = false;

    const revalidateCustomerSession = async () => {
      const authState = useAuthStore.getState();
      const staffState = useStaffAuthStore.getState();
      if (!authState.isAuthenticated || staffState.isAuthenticated) return;

      lastCustomerRevalidatedAtRef.current = Date.now();
      try {
        const { data } = await apiClient.get('/profile');
        if (!cancelled && data) {
          useAuthStore.getState().updateUser({
            email: data.email,
            firstName: data.firstName,
            lastName: data.lastName,
            avatarUrl: data.avatarUrl,
          });
        }
      } catch (err: any) {
        if (!cancelled && err?.response?.status === 401) {
          useAuthStore.getState().setAuth(null);
          fetchCart();
        }
      }
    };

    // Fetch cart first so optionalCustomerAuth seamlessly rotates any expired access cookie
    // before background customer session revalidation runs (eliminates transient 401 noise).
    (async () => {
      await fetchCart();
      if (!cancelled) {
        await revalidateCustomerSession();
      }
    })();

    const handleFocusOrVisible = () => {
      if (document.visibilityState === 'hidden') return;
      if (Date.now() - lastCustomerRevalidatedAtRef.current < 30_000) return;
      revalidateCustomerSession();
    };

    window.addEventListener('focus', handleFocusOrVisible);
    document.addEventListener('visibilitychange', handleFocusOrVisible);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', handleFocusOrVisible);
      document.removeEventListener('visibilitychange', handleFocusOrVisible);
    };
  }, [fetchCart]);

  const totalItems = items.length;

  return (
    <header className="sticky top-0 z-50 w-full">
      {/* Main Header Bar */}
      <div className="relative z-40 flex h-16 w-full items-center justify-between border-b border-border/40 bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/60">
        <div className="flex items-center gap-8">
          <Link href="/" className="flex items-center space-x-2">
            <span className="font-bold text-xl tracking-tight text-foreground">Acme Store</span>
          </Link>

          <nav className="hidden md:flex items-center h-16">
            <MegaMenu categories={categories} />
          </nav>
        </div>

        <div className="flex items-center gap-4">
          <GlobalSearch />

          {/* Staff Mode Indicator if Staff is logged in */}
          {mounted && isStaffAuthenticated && staff && (
            <Link
              href="/staff"
              className="hidden lg:inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-full border border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400 hover:bg-amber-500/20 transition-colors shadow-xs"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Staff Mode
            </Link>
          )}

          {/* Cart Button: Hidden/Disabled for staff sessions */}
          {mounted && isStaffAuthenticated && staff ? (
            <div className="hidden sm:flex items-center text-xs text-muted-foreground px-2.5 py-1 rounded-md bg-muted/60 border border-border/40 font-mono">
              Cart Off (Staff)
            </div>
          ) : (
            <Button variant="ghost" size="icon" className="relative" onClick={() => setIsOpen(true)}>
              <ShoppingCart className="h-5 w-5" />
              <AnimatePresence mode="popLayout">
                {mounted && totalItems > 0 && (
                  <motion.div
                    key={totalItems}
                    initial={{ scale: 0.5, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.5, opacity: 0 }}
                    transition={{ type: 'spring', stiffness: 500, damping: 15 }}
                    className="absolute -top-1 -right-1"
                  >
                    <Badge
                      variant="destructive"
                      className="h-5 w-5 flex items-center justify-center p-0 text-[10px]"
                    >
                      {totalItems}
                    </Badge>
                  </motion.div>
                )}
              </AnimatePresence>
              <span className="sr-only">Cart</span>
            </Button>
          )}

          {/* Staff User Avatar & Dropdown */}
          {mounted && isStaffAuthenticated && staff ? (
            <div className="hidden md:block">
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="rounded-full ring-2 ring-amber-500/30" />}>
                  {staff?.avatarUrl ? (
                    <Avatar className="h-8 w-8">
                      <AvatarImage src={staff.avatarUrl} alt="Staff Avatar" />
                      <AvatarFallback><ShieldCheck className="h-4 w-4" /></AvatarFallback>
                    </Avatar>
                  ) : (
                    <ShieldCheck className="h-5 w-5 text-amber-600 dark:text-amber-400" />
                  )}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="font-normal">
                      <div className="flex flex-col space-y-1">
                        <div className="flex items-center justify-between">
                          <p className="text-xs text-muted-foreground">Staff Member</p>
                          <span className="text-[10px] uppercase font-mono px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold">
                            {staff.role}
                          </span>
                        </div>
                        <p className="text-sm font-semibold truncate">
                          {staff?.firstName ? `${staff.firstName} ${staff.lastName || ''}`.trim() : staff.email}
                        </p>
                      </div>
                    </DropdownMenuLabel>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem render={<Link href="/staff" className="w-full cursor-pointer flex items-center" />}>
                    <LayoutDashboard className="w-4 h-4 mr-2" />
                    Staff Portal
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleStaffLogout} className="text-red-500 focus:text-red-500 cursor-pointer">
                    Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : mounted && isAuthenticated ? (
            /* Customer Avatar & Dropdown */
            <div className="hidden md:block">
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="rounded-full" />}>
                  {user?.avatarUrl ? (
                    <Avatar className="h-8 w-8">
                      <AvatarImage src={user.avatarUrl} alt="User Avatar" />
                      <AvatarFallback><User className="h-4 w-4" /></AvatarFallback>
                    </Avatar>
                  ) : (
                    <User className="h-5 w-5" />
                  )}
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel className="font-normal">
                      <div className="flex flex-col space-y-2">
                        <p className="text-xs leading-none text-muted-foreground">
                          Welcome back,
                        </p>
                        <p className="text-sm font-medium leading-none">
                          {user?.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : 'Customer'}
                        </p>
                      </div>
                    </DropdownMenuLabel>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem render={<Link href="/profile" className="w-full cursor-pointer" />}>
                    Profile Settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={handleLogout} className="text-red-500 focus:text-red-500 cursor-pointer">
                    Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ) : mounted ? (
            <div className="hidden md:flex gap-2">
              <Link href="/login" className={buttonVariants({ variant: 'ghost' })}>
                Log in
              </Link>
              <Link href="/register" className={buttonVariants()}>
                Sign up
              </Link>
            </div>
          ) : (
            <div className="w-20 h-10"></div>
          )}

          <MobileMenu
            categories={categories}
            isAuthenticated={isAuthenticated}
            user={user}
            handleLogout={handleLogout}
            isStaffAuthenticated={isStaffAuthenticated}
            staff={staff}
            handleStaffLogout={handleStaffLogout}
          />
        </div>
      </div>
    </header>
  );
}

'use client';

import { useState, useEffect, useRef, Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useStaffAuthStore, hasPermission } from '@/store/staffAuth';
import { apiClient } from '@/lib/api';
import { toast } from 'sonner';
import Link from 'next/link';
import {
    LayoutDashboard,
    ShoppingCart,
    Package,
    Tags,
    Users,
    UserPlus,
    ScrollText,
    KeyRound,
    LogOut,
    Store,
    ChevronUp,
    Loader2
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
    SidebarProvider,
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuItem,
    SidebarMenuButton,
    SidebarInset,
    SidebarTrigger,
} from '@/components/ui/sidebar';

function DeniedToastListener() {
    const searchParams = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();

    useEffect(() => {
        if (searchParams.get('denied') === 'true') {
            toast.error("Access Denied: You do not have permission to view that resource.");
            router.replace(pathname);
        }
    }, [searchParams, pathname, router]);

    return null;
}

export default function DashboardLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const { staff, setStaff, logout } = useStaffAuthStore();
    const pathname = usePathname();
    const [isVerifying, setIsVerifying] = useState(!staff);

    // If staff is present or hydrates from localStorage, dismiss full-screen verifying spinner
    useEffect(() => {
        if (staff) {
            setIsVerifying(false);
        }
    }, [staff]);

    const lastRevalidatedAtRef = useRef<number>(0);

    // Revalidate credentials and fresh permissions on mount & when returning to the tab
    // so both the sidebar and the HttpOnly storefront_staff_token cookie stay synced with PBAC updates
    useEffect(() => {
        let isMounted = true;

        const revalidateStaffProfile = (blocking: boolean) => {
            lastRevalidatedAtRef.current = Date.now();
            apiClient.get('/admin/auth/me')
                .then((res) => {
                    if (isMounted) {
                        setStaff(res.data);
                        if (blocking) {
                            setIsVerifying(false);
                        }
                    }
                })
                .catch((err) => {
                    if (!isMounted) return;
                    if (blocking || err.response?.status === 401) {
                        useStaffAuthStore.getState().setStaff(null);
                        window.location.href = '/staff/login';
                    }
                });
        };

        revalidateStaffProfile(!staff);

        const handleFocusOrVisible = () => {
            if (document.visibilityState === 'hidden') return;
            if (Date.now() - lastRevalidatedAtRef.current < 10_000) return;
            revalidateStaffProfile(false);
        };

        window.addEventListener('focus', handleFocusOrVisible);
        document.addEventListener('visibilitychange', handleFocusOrVisible);

        return () => {
            isMounted = false;
            window.removeEventListener('focus', handleFocusOrVisible);
            document.removeEventListener('visibilitychange', handleFocusOrVisible);
        };
    }, []);

    if (isVerifying || !staff) {
        return (
            <div className="flex h-screen w-full items-center justify-center bg-background">
                <div className="flex flex-col items-center gap-3 text-muted-foreground">
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                    <p className="text-sm font-medium">Verifying back-office credentials...</p>
                </div>
            </div>
        );
    }

    const handleLogout = async () => {
        await logout();
        window.location.href = '/staff/login';
    };

    const isAdmin = staff.role === 'admin';

    const links = [
        { name: 'Overview', href: '/staff', icon: LayoutDashboard, exact: true },
        ...(isAdmin || hasPermission(staff, 'orders:read') ? [
            { name: 'Orders', href: '/staff/orders', icon: ShoppingCart }
        ] : []),
        ...(isAdmin || hasPermission(staff, 'catalog:read') ? [
            { name: 'Products', href: '/staff/products', icon: Package },
            { name: 'Categories', href: '/staff/categories', icon: Tags }
        ] : []),
        ...(isAdmin || hasPermission(staff, 'customers:read') ? [
            { name: 'Customers', href: '/staff/customers', icon: Users }
        ] : []),
        ...(isAdmin ? [
            { name: 'Members', href: '/staff/members', icon: UserPlus },
            { name: 'Audit Logs', href: '/staff/audit-logs', icon: ScrollText }
        ] : []),
        { name: 'Security & 2FA', href: '/staff/security', icon: KeyRound }
    ];

    const getPageTitle = (path: string) => {
        if (path === '/staff') return 'Overview';
        if (path === '/staff/orders') return 'Orders';
        if (path === '/staff/products') return 'Products';
        if (path === '/staff/products/new') return 'Add New Product';
        if (path.startsWith('/staff/products/')) return 'Edit Product';
        if (path === '/staff/categories') return 'Categories';
        if (path === '/staff/customers') return 'Customers';
        if (path === '/staff/members') return 'Members';
        if (path === '/staff/audit-logs') return 'Audit Logs';
        if (path === '/staff/security') return 'Security & 2FA';

        const segments = path.split('/').filter(Boolean);
        const last = segments[segments.length - 1] || 'Overview';
        return last.charAt(0).toUpperCase() + last.slice(1);
    };

    const pageTitle = getPageTitle(pathname);

    return (
        <SidebarProvider>
            <Suspense fallback={null}>
                <DeniedToastListener />
            </Suspense>
            <Sidebar collapsible="icon" variant="inset">
                <SidebarHeader className="h-12 md:h-14 flex flex-row items-center justify-between px-4 group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:justify-center">
                    <h2 className="text-lg font-bold tracking-tight group-data-[collapsible=icon]:hidden">Storefront</h2>
                    <LayoutDashboard className="hidden group-data-[collapsible=icon]:block shrink-0" />
                </SidebarHeader>
                <SidebarContent>
                    <SidebarGroup>
                        <SidebarGroupLabel>Menu</SidebarGroupLabel>
                        <SidebarGroupContent>
                            <SidebarMenu>
                                {links.map((link) => {
                                    const isActive = link.exact
                                        ? pathname === link.href
                                        : pathname.startsWith(link.href);

                                    return (
                                        <SidebarMenuItem key={link.name}>
                                            <SidebarMenuButton isActive={isActive} tooltip={link.name} render={
                                                <Link href={link.href}>
                                                    <link.icon />
                                                    <span>{link.name}</span>
                                                </Link>
                                            } />
                                        </SidebarMenuItem>
                                    );
                                })}
                            </SidebarMenu>
                        </SidebarGroupContent>
                    </SidebarGroup>
                </SidebarContent>

                <SidebarFooter>
                    <DropdownMenu>
                        <DropdownMenuTrigger className="flex w-full items-center justify-between p-2 hover:bg-sidebar-accent rounded-md transition-colors outline-none border border-transparent hover:border-border group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:p-0 group-data-[collapsible=icon]:size-9">
                            <div className="flex items-center gap-3 overflow-hidden group-data-[collapsible=icon]:gap-0 group-data-[collapsible=icon]:justify-center">
                                <Avatar className="h-7 w-7 border shrink-0 rounded-full">
                                    <AvatarImage src={staff.avatarUrl || ''} />
                                    <AvatarFallback className="bg-background rounded-full">
                                        {staff.firstName ? staff.firstName[0]?.toUpperCase() : 'S'}
                                    </AvatarFallback>
                                </Avatar>
                                <div className="flex flex-col text-left overflow-hidden group-data-[collapsible=icon]:hidden">
                                    <span className="text-sm font-medium truncate">
                                        {staff.firstName ? `${staff.firstName} ${staff.lastName || ''}`.trim() : 'Staff'}
                                    </span>
                                    <span className="text-xs text-muted-foreground capitalize truncate">
                                        {staff.role}
                                    </span>
                                </div>
                            </div>
                            <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0 group-data-[collapsible=icon]:hidden" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-[220px] mb-2">
                            <DropdownMenuItem render={
                                <Link href="/" className="w-full cursor-pointer flex items-center">
                                    <Store className="w-4 h-4 mr-2" />
                                    View Storefront
                                </Link>
                            } />
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onClick={handleLogout} className="text-red-500 cursor-pointer flex items-center focus:text-red-500">
                                <LogOut className="w-4 h-4 mr-2" />
                                Log out
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </SidebarFooter>
            </Sidebar>

            <SidebarInset className="flex flex-col min-h-[calc(100svh-1rem)] m-2 md:m-2.5 md:ml-0 rounded-xl md:rounded-2xl border border-border/80 bg-background shadow-none overflow-hidden">
                <header className="flex h-12 md:h-14 shrink-0 items-center gap-2.5 border-b border-border/80 px-4 bg-background">
                    <SidebarTrigger className="-ml-1" />
                    <span className="text-sm font-semibold tracking-tight text-foreground">{pageTitle}</span>
                </header>
                <main className="flex-1 p-6 overflow-y-auto">
                    {children}
                </main>
            </SidebarInset>
        </SidebarProvider>
    );
}

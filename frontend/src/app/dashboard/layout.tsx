'use client';

import { useAuthStore } from '@/store/auth';
import { usePathname, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
    LayoutDashboard,
    ShoppingCart,
    Package,
    Tags,
    Users,
    UserPlus,
    LogOut,
    Settings,
    ChevronUp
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

export default function DashboardLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const { user, logout } = useAuthStore();
    const pathname = usePathname();
    const router = useRouter();

    if (!user) return null;

    const handleLogout = async () => {
        await logout();
        router.push('/login');
    };

    const isAdmin = user.role === 'admin';

    const links = [
        { name: 'Overview', href: '/dashboard', icon: LayoutDashboard, exact: true },
        { name: 'Orders', href: '/dashboard/orders', icon: ShoppingCart },
        ...(isAdmin ? [
            { name: 'Products', href: '/dashboard/products', icon: Package },
            { name: 'Categories', href: '/dashboard/categories', icon: Tags },
            { name: 'Customers', href: '/dashboard/customers', icon: Users },
            { name: 'Staff', href: '/dashboard/staff', icon: UserPlus },
        ] : [])
    ];

    return (
        <SidebarProvider>
            <Sidebar collapsible="icon">
                <SidebarHeader className="h-16 border-b flex flex-row items-center justify-between px-4 group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:justify-center">
                    <h2 className="text-xl font-bold tracking-tight group-data-[collapsible=icon]:hidden">Storefront</h2>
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
                        <DropdownMenuTrigger className="flex w-full items-center justify-between p-2 hover:bg-sidebar-accent rounded-md transition-colors outline-none border border-transparent hover:border-border group-data-[collapsible=icon]:justify-center">
                            <div className="flex items-center gap-3 overflow-hidden">
                                <Avatar className="h-7 w-7 border shrink-0 rounded-full">
                                    <AvatarImage src={user.avatarUrl || ''} />
                                    <AvatarFallback className="bg-background rounded-full">
                                        {user.firstName ? user.firstName[0].toUpperCase() : 'U'}
                                    </AvatarFallback>
                                </Avatar>
                                <div className="flex flex-col text-left overflow-hidden group-data-[collapsible=icon]:hidden">
                                    <span className="text-sm font-medium truncate">
                                        {user.firstName ? `${user.firstName} ${user.lastName || ''}`.trim() : 'User'}
                                    </span>
                                    <span className="text-xs text-muted-foreground capitalize truncate">
                                        {user.role}
                                    </span>
                                </div>
                            </div>
                            <ChevronUp className="w-4 h-4 text-muted-foreground shrink-0 group-data-[collapsible=icon]:hidden" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-[220px] mb-2">
                            <DropdownMenuItem render={
                                <Link href="/profile" className="w-full cursor-pointer flex items-center">
                                    <Settings className="w-4 h-4 mr-2" />
                                    Profile Settings
                                </Link>
                            } />
                            <DropdownMenuItem render={
                                <Link href="/" className="w-full cursor-pointer flex items-center">
                                    <LayoutDashboard className="w-4 h-4 mr-2" />
                                    Storefront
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

            <SidebarInset className="flex flex-col min-h-screen">
                <header className="flex h-16 shrink-0 items-center gap-2 border-b bg-background px-4 sticky top-0 z-10">
                    <SidebarTrigger className="-ml-1" />
                </header>
                <main className="flex-1 p-6 overflow-x-hidden">
                    {children}
                </main>
            </SidebarInset>
        </SidebarProvider>
    );
}

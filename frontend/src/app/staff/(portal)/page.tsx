'use client';

import { useEffect, useState } from 'react';
import { apiClient } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { useStaffAuthStore, hasPermission } from '@/store/staffAuth';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { DollarSign, ShoppingBag, Package, ShoppingCart, ArrowRight } from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import Link from 'next/link';

export default function StaffOverview() {
    const { staff } = useStaffAuthStore();
    const [analytics, setAnalytics] = useState<{
        totalOrders: number;
        totalRevenue: number;
        currency?: string;
    } | null>(null);
    const [loading, setLoading] = useState(true);

    const canReadAnalytics = staff?.role === 'admin' || hasPermission(staff, 'analytics:read');
    const canReadOrders = staff?.role === 'admin' || hasPermission(staff, 'orders:read');
    const canReadCatalog = staff?.role === 'admin' || hasPermission(staff, 'catalog:read');

    useEffect(() => {
        if (!canReadAnalytics) {
            setLoading(false);
            return;
        }

        const fetchAnalytics = async () => {
            try {
                const res = await apiClient.get('/admin/analytics');
                setAnalytics(res.data);
            } catch (error) {
                console.error('Failed to fetch analytics', error);
            } finally {
                setLoading(false);
            }
        };
        fetchAnalytics();
    }, [canReadAnalytics]);

    return (
        <div className="space-y-6">
            <div>
                <h2 className="text-2xl font-bold tracking-tight">
                    Welcome back{staff?.firstName ? `, ${staff.firstName}` : ''}
                </h2>
                <p className="text-sm text-muted-foreground">
                    Store operations overview and quick shortcuts.
                </p>
            </div>

            {canReadAnalytics ? (
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                            <CardTitle className="text-sm font-medium">Total Revenue</CardTitle>
                            <DollarSign className="h-4 w-4 text-muted-foreground" />
                        </CardHeader>
                        <CardContent>
                            {loading ? (
                                <Skeleton className="h-8 w-24" />
                            ) : (
                                <div className="text-2xl font-bold">
                                    {formatCurrency(analytics?.totalRevenue || 0, analytics?.currency)}
                                </div>
                            )}
                            <p className="text-xs text-muted-foreground">All time net revenue (paid orders)</p>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                            <CardTitle className="text-sm font-medium">Total Orders</CardTitle>
                            <ShoppingBag className="h-4 w-4 text-muted-foreground" />
                        </CardHeader>
                        <CardContent>
                            {loading ? (
                                <Skeleton className="h-8 w-24" />
                            ) : (
                                <div className="text-2xl font-bold">+{analytics?.totalOrders || 0}</div>
                            )}
                            <p className="text-xs text-muted-foreground">All time successful orders</p>
                        </CardContent>
                    </Card>
                </div>
            ) : null}

            {/* Operational Quick Shortcuts */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {canReadOrders && (
                    <Card className="hover:border-primary/50 transition-colors">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <ShoppingCart className="w-4 h-4 text-primary" />
                                Orders & Fulfillment
                            </CardTitle>
                            <CardDescription>Review pending customer orders and update shipping status.</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <Link href="/staff/orders">
                                <Button variant="outline" size="sm" className="w-full justify-between">
                                    Manage Orders <ArrowRight className="w-3.5 h-3.5" />
                                </Button>
                            </Link>
                        </CardContent>
                    </Card>
                )}

                {canReadCatalog && (
                    <Card className="hover:border-primary/50 transition-colors">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <Package className="w-4 h-4 text-primary" />
                                Product Catalog
                            </CardTitle>
                            <CardDescription>Browse active merchandise, inventory stock levels, and prices.</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <Link href="/staff/products">
                                <Button variant="outline" size="sm" className="w-full justify-between">
                                    View Products <ArrowRight className="w-3.5 h-3.5" />
                                </Button>
                            </Link>
                        </CardContent>
                    </Card>
                )}
            </div>
        </div>
    );
}

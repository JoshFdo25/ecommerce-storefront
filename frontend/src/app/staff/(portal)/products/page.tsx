'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { apiClient } from '@/lib/api';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Trash2, Edit, Plus, Image as ImageIcon, Search, ChevronLeft, ChevronRight, PackageSearch, AlertTriangle, ArrowUpDown, ArrowUp, ArrowDown, AlertCircle } from 'lucide-react';
import Link from 'next/link';
import { Skeleton } from "@/components/ui/skeleton";
import { ImageWithFallback } from "@/components/ui/image-with-fallback";
import { useAdminProducts } from '@/hooks/useAdminProducts';
import { useQueryClient } from '@tanstack/react-query';
import { useStaffAuthStore, hasPermission } from '@/store/staffAuth';

export default function ProductsDashboard() {
    const router = useRouter();
    const queryClient = useQueryClient();
    const { staff } = useStaffAuthStore();
    
    const canWrite = staff?.role === 'admin' || hasPermission(staff, 'catalog:write');
    const canDelete = staff?.role === 'admin' || hasPermission(staff, 'catalog:delete');
    
    // Pagination & Search State
    const [page, setPage] = useState(1);
    const [limit] = useState(10);
    const [searchInput, setSearchInput] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [sortConfig, setSortConfig] = useState({ column: 'createdAt', order: 'desc' });

    // Debounce search input (300ms)
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(searchInput);
            setPage(1); // Reset to first page on new search
        }, 300);
        return () => clearTimeout(timer);
    }, [searchInput]);

    const { data, isLoading, isError } = useAdminProducts(page, limit, debouncedSearch, sortConfig.column, sortConfig.order);
    
    const products = data?.products || [];
    const totalPages = data?.totalPages || 1;

    const handleDelete = async (id: string) => {
        try {
            await apiClient.delete(`/catalog/products/${id}`);
            toast.success("Product deleted successfully");
            queryClient.invalidateQueries({ queryKey: ['adminProducts'] });
        } catch (error: any) {
            toast.error(error.response?.data?.error || "Failed to delete product");
        }
    };

    const formatCurrency = (cents: number) => {
        return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
    };

    const handleSort = (column: string) => {
        setSortConfig(current => ({
            column,
            order: current.column === column && current.order === 'desc' ? 'asc' : 'desc'
        }));
        setPage(1);
    };
    
    const getSortIcon = (column: string) => {
        if (sortConfig.column !== column) return <ArrowUpDown className="ml-2 h-4 w-4" />;
        return sortConfig.order === 'asc' ? <ArrowUp className="ml-2 h-4 w-4" /> : <ArrowDown className="ml-2 h-4 w-4" />;
    };

    const renderStockBadge = (stock: number) => {
        if (stock === 0) return (
            <Badge variant="destructive" className="gap-1.5 py-1">
                <AlertCircle className="h-3.5 w-3.5" /> Out of Stock (0)
            </Badge>
        );
        if (stock <= 10) return (
            <Badge variant="secondary" className="gap-1.5 py-1 bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-500 hover:bg-yellow-100">
                <AlertTriangle className="h-3.5 w-3.5" /> Low Stock ({stock})
            </Badge>
        );
        return (
            <Badge className="gap-1.5 py-1 bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-900/30 dark:text-emerald-500">
                <div className="w-2 h-2 rounded-full bg-emerald-500" /> In Stock ({stock})
            </Badge>
        );
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-4">
                <div className="relative w-full sm:w-72">
                    <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                    <Input
                        type="text"
                        placeholder="Search products..."
                        className="pl-8"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                    />
                </div>
                {canWrite && (
                    <Link href="/staff/products/new" className="w-full sm:w-auto">
                        <Button className="w-full">
                            <Plus className="w-4 h-4 mr-2" />
                            Add Product
                        </Button>
                    </Link>
                )}
            </div>
            
            <div className="rounded-md border bg-card overflow-hidden">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-[80px]">Image</TableHead>
                            <TableHead className="w-[35%] min-w-[250px]">
                                <Button variant="ghost" onClick={() => handleSort('name')} className="h-8 px-2 -ml-2 hover:bg-transparent font-medium">
                                    Name {getSortIcon('name')}
                                </Button>
                            </TableHead>
                            <TableHead className="w-[20%] min-w-[150px]">Category</TableHead>
                            <TableHead className="w-[15%] min-w-[120px]">
                                <Button variant="ghost" onClick={() => handleSort('price')} className="h-8 px-2 -ml-2 hover:bg-transparent font-medium">
                                    Price {getSortIcon('price')}
                                </Button>
                            </TableHead>
                            <TableHead className="w-[20%] min-w-[160px]">
                                <Button variant="ghost" onClick={() => handleSort('stockQuantity')} className="h-8 px-2 -ml-2 hover:bg-transparent font-medium">
                                    Status {getSortIcon('stockQuantity')}
                                </Button>
                            </TableHead>
                            <TableHead className="w-[100px] text-right">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {isLoading ? (
                            Array.from({ length: 5 }).map((_, i) => (
                                <TableRow key={i}>
                                    <TableCell>
                                        <Skeleton className="w-10 h-10 rounded-md" />
                                    </TableCell>
                                    <TableCell>
                                        <Skeleton className="h-5 w-32 mb-2" />
                                        <Skeleton className="h-3 w-24" />
                                    </TableCell>
                                    <TableCell><Skeleton className="h-4 w-24" /></TableCell>
                                    <TableCell><Skeleton className="h-4 w-16" /></TableCell>
                                    <TableCell><Skeleton className="h-6 w-24 rounded-full" /></TableCell>
                                    <TableCell className="text-right">
                                        <div className="flex justify-end gap-2">
                                            <Skeleton className="h-8 w-8 rounded-md" />
                                            <Skeleton className="h-8 w-8 rounded-md" />
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))
                        ) : isError ? (
                            <TableRow>
                                <TableCell colSpan={6} className="h-48 text-center">
                                    <div className="flex flex-col items-center justify-center text-muted-foreground space-y-2">
                                        <AlertTriangle className="w-12 h-12 text-destructive opacity-80 mb-2" />
                                        <p className="text-lg font-medium text-foreground">Error loading products</p>
                                        <p className="text-sm">Please try refreshing the page.</p>
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : products.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={6} className="h-48 text-center">
                                    <div className="flex flex-col items-center justify-center text-muted-foreground space-y-2">
                                        <PackageSearch className="w-12 h-12 opacity-50 mb-2" />
                                        <p className="text-lg font-medium text-foreground">No products found</p>
                                        <p className="text-sm">Try adjusting your search or add a new product.</p>
                                    </div>
                                </TableCell>
                            </TableRow>
                        ) : (
                            products.map((product) => (
                                <TableRow 
                                    key={product.id}
                                    className={canWrite ? "cursor-pointer hover:bg-muted/50 transition-colors" : ""}
                                    onClick={() => { if (canWrite) router.push(`/staff/products/${product.id}`); }}
                                >
                                    <TableCell>
                                        <div className="w-10 h-10 rounded-md overflow-hidden bg-muted flex items-center justify-center relative">
                                            {product.images && product.images.length > 0 ? (
                                                <ImageWithFallback src={product.images[0]} alt={product.name} width={40} height={40} className="w-full h-full object-cover" />
                                            ) : (
                                                <ImageIcon className="w-4 h-4 text-muted-foreground" />
                                            )}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="font-medium">{product.name}</div>
                                        <div className="text-xs text-muted-foreground truncate max-w-[200px]">{product.slug}</div>
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">
                                        {product.categoryName || 'Uncategorized'}
                                    </TableCell>
                                    <TableCell>{formatCurrency(product.price)}</TableCell>
                                    <TableCell>
                                        <div className="flex items-center gap-2">
                                            {renderStockBadge(product.stockQuantity)}
                                        </div>
                                    </TableCell>
                                    <TableCell className="text-right space-x-2" onClick={(e) => e.stopPropagation()}>
                                        {canWrite && (
                                            <Link href={`/staff/products/${product.id}`}>
                                                <Button variant="outline" size="sm">
                                                    <Edit className="w-4 h-4" />
                                                </Button>
                                            </Link>
                                        )}
                                        {canDelete && (
                                            <AlertDialog>
                                                <AlertDialogTrigger render={<Button variant="destructive" size="sm" />}>
                                                    <Trash2 className="w-4 h-4" />
                                                </AlertDialogTrigger>
                                                <AlertDialogContent>
                                                    <AlertDialogHeader>
                                                        <AlertDialogTitle>Delete Product</AlertDialogTitle>
                                                        <AlertDialogDescription>
                                                            Are you sure? This will soft-delete the product and permanently remove its images from storage.
                                                        </AlertDialogDescription>
                                                    </AlertDialogHeader>
                                                    <AlertDialogFooter>
                                                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                                                        <AlertDialogAction onClick={() => handleDelete(product.id)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                                                            Delete
                                                        </AlertDialogAction>
                                                    </AlertDialogFooter>
                                                </AlertDialogContent>
                                            </AlertDialog>
                                        )}
                                        {!canWrite && !canDelete && (
                                            <span className="text-xs text-muted-foreground">Read Only</span>
                                        )}
                                    </TableCell>
                                </TableRow>
                            ))
                        )}
                    </TableBody>
                </Table>
                
                {/* Pagination Footer */}
                {totalPages > 1 && (
                    <div className="flex items-center justify-between px-4 py-3 border-t">
                        <div className="text-sm text-muted-foreground">
                            Page {page} of {totalPages}
                        </div>
                        <div className="flex items-center space-x-2">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setPage((p) => Math.max(1, p - 1))}
                                disabled={page === 1 || isLoading}
                            >
                                <ChevronLeft className="h-4 w-4 mr-1" />
                                Previous
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                disabled={page === totalPages || isLoading}
                            >
                                Next
                                <ChevronRight className="h-4 w-4 ml-1" />
                            </Button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}

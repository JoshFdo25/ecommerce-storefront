'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { apiClient } from '@/lib/api';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { format } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useStaffAuthStore } from '@/store/staffAuth';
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
import { ChevronLeft, ChevronRight, Search, Trash2, X } from 'lucide-react';

interface Customer {
    id: string;
    email: string;
    createdAt: string;
    profile: {
        firstName: string | null;
        lastName: string | null;
        phone: string | null;
    } | null;
}

const PAGE_LIMIT = 25;

export default function CustomersDashboard() {
    const { staff } = useStaffAuthStore();
    const isAdmin = staff?.role === 'admin';
    const [customers, setCustomers] = useState<Customer[]>([]);
    const [loading, setLoading] = useState(true);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalCustomers, setTotalCustomers] = useState(0);
    const [searchInput, setSearchInput] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const latestRequestId = useRef(0);

    // Debounce search input and reset to page 1 on filter change
    useEffect(() => {
        const timer = setTimeout(() => {
            const trimmed = searchInput.trim();
            setDebouncedSearch((prev) => {
                if (prev !== trimmed) {
                    setPage(1);
                }
                return trimmed;
            });
        }, 300);
        return () => clearTimeout(timer);
    }, [searchInput]);

    const fetchCustomers = useCallback(async () => {
        const requestId = ++latestRequestId.current;
        setLoading(true);
        try {
            const res = await apiClient.get('/admin/customers', {
                params: {
                    page,
                    limit: PAGE_LIMIT,
                    ...(debouncedSearch ? { search: debouncedSearch } : {}),
                },
            });
            if (requestId !== latestRequestId.current) return;

            if (Array.isArray(res.data)) {
                setCustomers(res.data);
                setTotalCustomers(res.data.length);
                setTotalPages(1);
            } else {
                setCustomers(res.data.customers || []);
                setTotalCustomers(res.data.total || 0);
                setTotalPages(res.data.totalPages || 1);
            }
        } catch {
            if (requestId === latestRequestId.current) {
                toast.error("Failed to fetch customers");
            }
        } finally {
            if (requestId === latestRequestId.current) {
                setLoading(false);
            }
        }
    }, [page, debouncedSearch]);

    useEffect(() => {
        fetchCustomers();
    }, [fetchCustomers]);

    const handleDelete = async (customerId: string) => {
        try {
            await apiClient.delete(`/admin/customers/${customerId}`);
            toast.success("Customer account banned/deleted successfully");
            if (customers.length === 1 && page > 1) {
                setPage((p) => Math.max(1, p - 1));
            } else {
                fetchCustomers();
            }
        } catch {
            toast.error("Failed to delete customer");
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative w-full sm:max-w-sm">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                        placeholder="Search by email, name, or phone..."
                        className="pl-8 pr-8 h-9"
                        aria-label="Search customers"
                    />
                    {searchInput && (
                        <button
                            type="button"
                            onClick={() => setSearchInput('')}
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                            aria-label="Clear search"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    )}
                </div>
                <p className="text-sm text-muted-foreground">
                    {loading
                        ? 'Loading customers...'
                        : `${totalCustomers} active ${totalCustomers === 1 ? 'customer' : 'customers'}${totalPages > 1 ? ` · Page ${page} of ${totalPages}` : ''}`}
                </p>
            </div>

            <div className="rounded-md border bg-card">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>Email</TableHead>
                            <TableHead>Name</TableHead>
                            <TableHead>Phone</TableHead>
                            <TableHead>Joined</TableHead>
                            <TableHead className="text-right">Actions</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {loading ? (
                            <TableRow>
                                <TableCell colSpan={5} className="text-center h-24">Loading customers...</TableCell>
                            </TableRow>
                        ) : customers.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={5} className="text-center h-24">
                                    {debouncedSearch
                                        ? `No active customers matching "${debouncedSearch}".`
                                        : 'No active customers found.'}
                                </TableCell>
                            </TableRow>
                        ) : (
                            customers.map((customer) => {
                                const fullName = [customer.profile?.firstName, customer.profile?.lastName]
                                    .filter(Boolean)
                                    .join(' ');
                                return (
                                    <TableRow key={customer.id}>
                                        <TableCell className="font-medium">{customer.email}</TableCell>
                                        <TableCell>{fullName || 'N/A'}</TableCell>
                                        <TableCell>{customer.profile?.phone || 'N/A'}</TableCell>
                                        <TableCell>{format(new Date(customer.createdAt), 'MMM dd, yyyy')}</TableCell>
                                        <TableCell className="text-right">
                                            {isAdmin ? (
                                                <AlertDialog>
                                                    <AlertDialogTrigger render={<Button variant="destructive" size="sm" className="h-8" />}>
                                                        <Trash2 className="w-4 h-4 mr-1" /> Ban
                                                    </AlertDialogTrigger>
                                                    <AlertDialogContent>
                                                        <AlertDialogHeader>
                                                            <AlertDialogTitle>Are you absolutely sure?</AlertDialogTitle>
                                                            <AlertDialogDescription>
                                                                This action will soft-delete the user&apos;s account, preventing them from logging in, while preserving their financial transaction history.
                                                            </AlertDialogDescription>
                                                        </AlertDialogHeader>
                                                        <AlertDialogFooter>
                                                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                                                            <AlertDialogAction onClick={() => handleDelete(customer.id)} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
                                                                Ban User
                                                            </AlertDialogAction>
                                                        </AlertDialogFooter>
                                                    </AlertDialogContent>
                                                </AlertDialog>
                                            ) : (
                                                <span className="text-xs text-muted-foreground">Read Only</span>
                                            )}
                                        </TableCell>
                                    </TableRow>
                                );
                            })
                        )}
                    </TableBody>
                </Table>
            </div>

            {totalPages > 1 && (
                <div className="flex items-center justify-end gap-2">
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={page <= 1 || loading}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                        <ChevronLeft className="w-4 h-4 mr-1" />
                        Previous
                    </Button>
                    <Button
                        variant="outline"
                        size="sm"
                        disabled={page >= totalPages || loading}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                        Next
                        <ChevronRight className="w-4 h-4 ml-1" />
                    </Button>
                </div>
            )}
        </div>
    );
}

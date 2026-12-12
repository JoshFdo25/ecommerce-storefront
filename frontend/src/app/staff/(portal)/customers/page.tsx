'use client';

import { useEffect, useState } from 'react';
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
import { Trash2 } from 'lucide-react';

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

export default function CustomersDashboard() {
    const { staff } = useStaffAuthStore();
    const isAdmin = staff?.role === 'admin';
    const [customers, setCustomers] = useState<Customer[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        fetchCustomers();
    }, []);

    const fetchCustomers = async () => {
        try {
            const res = await apiClient.get('/admin/customers');
            setCustomers(res.data);
        } catch (error) {
            toast.error("Failed to fetch customers");
        } finally {
            setLoading(false);
        }
    };

    const handleDelete = async (customerId: string) => {
        try {
            await apiClient.delete(`/admin/customers/${customerId}`);
            setCustomers(customers.filter(c => c.id !== customerId));
            toast.success("Customer account banned/deleted successfully");
        } catch (error) {
            toast.error("Failed to delete customer");
        }
    };

    return (
        <div className="space-y-6">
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
                                <TableCell colSpan={5} className="text-center h-24">No active customers found.</TableCell>
                            </TableRow>
                        ) : (
                            customers.map((customer) => (
                                <TableRow key={customer.id}>
                                    <TableCell className="font-medium">{customer.email}</TableCell>
                                    <TableCell>
                                        {customer.profile?.firstName} {customer.profile?.lastName}
                                    </TableCell>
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
                                                            This action will soft-delete the user's account, preventing them from logging in, while preserving their financial transaction history.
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
                            ))
                        )}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}

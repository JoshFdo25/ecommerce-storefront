'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { apiClient } from '@/lib/api';
import { cn, formatCurrency } from '@/lib/utils';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { format } from "date-fns";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { useStaffAuthStore, hasPermission } from '@/store/staffAuth';
import { RotateCcw, Loader2, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';

interface OrderItem {
    id: string;
    productId: string | null;
    productNameAtPurchase: string;
    quantity: number;
    priceAtPurchase: number;
}

interface Order {
    id: string;
    createdAt: string;
    totalAmount: number;
    refundedAmount?: number;
    currency?: string;
    status: 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled';
    paymentStatus?: string;
    stripePaymentIntentId?: string | null;
    stripeChargeId?: string | null;
    shippingAddress?: {
        email?: string;
        firstName?: string;
        lastName?: string;
        mobile?: string;
        addressLine1?: string;
        addressLine2?: string | null;
        city?: string;
        state?: string;
        postalCode?: string;
        country?: string;
    } | null;
    items?: OrderItem[];
    user: { email: string } | null;
}

const getPaymentBadge = (paymentStatus?: string) => {
    switch (paymentStatus) {
        case 'paid':
            return <Badge className="bg-emerald-600 hover:bg-emerald-600 text-white text-xs">Paid</Badge>;
        case 'processing':
            return <Badge className="bg-blue-600 hover:bg-blue-600 text-white text-xs">Processing</Badge>;
        case 'partially_refunded':
            return <Badge className="bg-amber-600 hover:bg-amber-600 text-white text-xs">Partial Refund</Badge>;
        case 'refunded':
            return <Badge variant="secondary" className="text-xs">Refunded</Badge>;
        case 'refund_required':
            return <Badge variant="destructive" className="text-xs">Refund Required</Badge>;
        case 'disputed':
            return <Badge variant="destructive" className="text-xs">Disputed</Badge>;
        case 'failed':
            return <Badge variant="destructive" className="text-xs">Failed</Badge>;
        case 'canceled':
            return <Badge variant="outline" className="text-xs text-muted-foreground">Canceled</Badge>;
        default:
            return <Badge variant="outline" className="text-xs text-muted-foreground">Unpaid</Badge>;
    }
};

export default function OrdersDashboard() {
    const { staff } = useStaffAuthStore();
    const canWrite = staff?.role === 'admin' || hasPermission(staff, 'orders:write');
    const [orders, setOrders] = useState<Order[]>([]);
    const [loading, setLoading] = useState(true);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [totalOrders, setTotalOrders] = useState(0);
    const [paymentFilter, setPaymentFilter] = useState<string>('placed');
    const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
    const [refundTarget, setRefundTarget] = useState<Order | null>(null);
    const [isRefunding, setIsRefunding] = useState(false);

    const fetchOrders = useCallback(async () => {
        setLoading(true);
        try {
            const res = await apiClient.get('/admin/orders', {
                params: {
                    page,
                    limit: 20,
                    ...(paymentFilter !== 'all' ? { paymentStatus: paymentFilter } : {}),
                },
            });
            if (Array.isArray(res.data)) {
                setOrders(res.data);
                setTotalOrders(res.data.length);
                setTotalPages(1);
            } else {
                setOrders(res.data.orders || []);
                setTotalOrders(res.data.total || 0);
                setTotalPages(res.data.totalPages || 1);
            }
        } catch {
            toast.error("Failed to fetch orders");
        } finally {
            setLoading(false);
        }
    }, [page, paymentFilter]);

    useEffect(() => {
        fetchOrders();
    }, [fetchOrders]);

    const handleStatusChange = async (orderId: string, newStatus: string) => {
        try {
            const res = await apiClient.put(`/admin/orders/${orderId}/status`, { status: newStatus });
            setOrders((prev) => prev.map((o) => (o.id === orderId ? { ...o, ...res.data } : o)));
            toast.success(
                newStatus === 'cancelled'
                    ? "Order cancelled and synchronized with Stripe"
                    : "Order status updated"
            );
        } catch (error: any) {
            toast.error(error?.response?.data?.error || "Failed to update status");
        }
    };

    const handleConfirmRefund = async () => {
        if (!refundTarget) return;
        setIsRefunding(true);
        try {
            const res = await apiClient.post(`/admin/orders/${refundTarget.id}/refund`, {
                reason: 'requested_by_customer',
                restock: refundTarget.status === 'processing',
            });
            setOrders((prev) => prev.map((o) => (o.id === refundTarget.id ? { ...o, ...res.data.order } : o)));
            toast.success("Full refund issued via Stripe");
            setRefundTarget(null);
        } catch (error: any) {
            toast.error(error?.response?.data?.error || "Failed to process refund");
        } finally {
            setIsRefunding(false);
        }
    };

    const canRefundOrder = (order: Order) => {
        const remaining = Number(order.totalAmount) - Number(order.refundedAmount || 0);
        return (
            canWrite &&
            Boolean(order.stripePaymentIntentId) &&
            remaining > 0 &&
            ['paid', 'partially_refunded', 'refund_required'].includes(order.paymentStatus || '')
        );
    };

    const colCount = canWrite ? 8 : 7;

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-sm text-muted-foreground">
                    Showing page <strong>{page}</strong> of <strong>{totalPages}</strong> ({totalOrders} total orders)
                </div>
                <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground">Payment Filter:</span>
                    <Select
                        value={paymentFilter}
                        onValueChange={(val) => {
                            setPaymentFilter(val || 'placed');
                            setPage(1);
                        }}
                    >
                        <SelectTrigger className="w-[195px] h-8 text-xs">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="placed">Placed Orders</SelectItem>
                            <SelectItem value="all">All (incl. Abandoned)</SelectItem>
                            <SelectItem value="paid">Paid</SelectItem>
                            <SelectItem value="processing">Processing (Async)</SelectItem>
                            <SelectItem value="unpaid">Unpaid</SelectItem>
                            <SelectItem value="partially_refunded">Partial Refund</SelectItem>
                            <SelectItem value="refunded">Refunded</SelectItem>
                            <SelectItem value="refund_required">Refund Required</SelectItem>
                            <SelectItem value="disputed">Disputed</SelectItem>
                            <SelectItem value="failed">Failed</SelectItem>
                            <SelectItem value="canceled">Canceled</SelectItem>
                        </SelectContent>
                    </Select>
                </div>
            </div>

            <div className="rounded-md border bg-card">
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead className="w-8" />
                            <TableHead>Order ID</TableHead>
                            <TableHead>Customer</TableHead>
                            <TableHead>Date</TableHead>
                            <TableHead>Total</TableHead>
                            <TableHead>Payment</TableHead>
                            <TableHead>Fulfillment</TableHead>
                            {canWrite && <TableHead className="text-right">Actions</TableHead>}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {loading ? (
                            <TableRow>
                                <TableCell colSpan={colCount} className="text-center h-24">Loading orders...</TableCell>
                            </TableRow>
                        ) : orders.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={colCount} className="text-center h-24">No orders found.</TableCell>
                            </TableRow>
                        ) : (
                            orders.map((order) => {
                                const customerDisplay =
                                    order.user?.email ||
                                    (order.shippingAddress?.email ? `${order.shippingAddress.email} (Guest)` : 'Guest');
                                const refundedAmt = Number(order.refundedAmount || 0);
                                const isExpanded = expandedOrderId === order.id;

                                return (
                                    <React.Fragment key={order.id}>
                                        <TableRow
                                            onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                                            onKeyDown={(e) => {
                                                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                                                    e.preventDefault();
                                                    setExpandedOrderId(isExpanded ? null : order.id);
                                                }
                                            }}
                                            tabIndex={0}
                                            aria-expanded={isExpanded}
                                            className={cn(
                                                "cursor-pointer transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:bg-muted/50",
                                                isExpanded && "bg-muted/30"
                                            )}
                                        >
                                            <TableCell>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="h-7 w-7"
                                                    onClick={(e) => {
                                                        e.stopPropagation();
                                                        setExpandedOrderId(isExpanded ? null : order.id);
                                                    }}
                                                    aria-label={isExpanded ? "Collapse order details" : "Expand order details"}
                                                >
                                                    <ChevronDown
                                                        className={cn(
                                                            "w-4 h-4 text-muted-foreground transition-transform duration-200",
                                                            isExpanded && "rotate-180 text-foreground"
                                                        )}
                                                    />
                                                </Button>
                                            </TableCell>
                                            <TableCell className="font-medium text-xs font-mono">
                                                {order.id.split('-')[0]}...
                                            </TableCell>
                                            <TableCell className="text-sm">{customerDisplay}</TableCell>
                                            <TableCell className="text-sm">
                                                {format(new Date(order.createdAt), 'MMM dd, yyyy')}
                                            </TableCell>
                                            <TableCell className="text-sm">
                                                <div>{formatCurrency(order.totalAmount, order.currency)}</div>
                                                {refundedAmt > 0 && (
                                                    <div className="text-xs text-muted-foreground">
                                                        Refunded: {formatCurrency(refundedAmt, order.currency)}
                                                    </div>
                                                )}
                                            </TableCell>
                                            <TableCell>{getPaymentBadge(order.paymentStatus)}</TableCell>
                                            <TableCell onClick={(e) => e.stopPropagation()}>
                                                {canWrite ? (
                                                    <Select
                                                        value={order.status}
                                                        disabled={order.status === 'cancelled' || order.status === 'delivered'}
                                                        onValueChange={(val) => { if (val) handleStatusChange(order.id, val); }}
                                                    >
                                                        <SelectTrigger className="w-[140px] h-8 text-xs">
                                                            <SelectValue />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            <SelectItem value="pending" disabled>Pending</SelectItem>
                                                            <SelectItem value="processing">Processing</SelectItem>
                                                            <SelectItem value="shipped">Shipped</SelectItem>
                                                            <SelectItem value="delivered">Delivered</SelectItem>
                                                            <SelectItem value="cancelled">Cancelled</SelectItem>
                                                        </SelectContent>
                                                    </Select>
                                                ) : (
                                                    <Badge variant="outline" className="capitalize text-xs font-mono">
                                                        {order.status}
                                                    </Badge>
                                                )}
                                            </TableCell>
                                            {canWrite && (
                                                <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                                                    {canRefundOrder(order) ? (
                                                        <Button
                                                            type="button"
                                                            variant="outline"
                                                            size="sm"
                                                            className="h-8 text-xs gap-1.5"
                                                            onClick={() => setRefundTarget(order)}
                                                        >
                                                            <RotateCcw className="w-3.5 h-3.5" />
                                                            Refund
                                                        </Button>
                                                    ) : (
                                                        <span className="text-xs text-muted-foreground">—</span>
                                                    )}
                                                </TableCell>
                                            )}
                                        </TableRow>
                                        <AnimatePresence initial={false}>
                                            {isExpanded && (
                                                <TableRow className="bg-muted/20 hover:bg-muted/20 border-b">
                                                    <TableCell colSpan={colCount} className="p-0 border-b-0">
                                                        <motion.div
                                                            initial={{ height: 0, opacity: 0, y: -4 }}
                                                            animate={{ height: 'auto', opacity: 1, y: 0 }}
                                                            exit={{ height: 0, opacity: 0, y: -4 }}
                                                            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                                                            className="overflow-hidden"
                                                        >
                                                            <div className="p-4 pl-6 border-l-2 border-l-primary/70 grid grid-cols-1 md:grid-cols-3 gap-6 text-xs">
                                                                <div className="space-y-1.5">
                                                                    <p className="font-semibold text-foreground uppercase tracking-wider">Payment Details</p>
                                                                    <p><span className="text-muted-foreground">Order UUID:</span> <span className="font-mono">{order.id}</span></p>
                                                                    <p><span className="text-muted-foreground">Stripe PI:</span> <span className="font-mono">{order.stripePaymentIntentId || 'None'}</span></p>
                                                                    {order.stripeChargeId && (
                                                                        <p><span className="text-muted-foreground">Stripe Charge:</span> <span className="font-mono">{order.stripeChargeId}</span></p>
                                                                    )}
                                                                </div>
                                                                <div className="space-y-1.5">
                                                                    <p className="font-semibold text-foreground uppercase tracking-wider">Shipping Address</p>
                                                                    {order.shippingAddress ? (
                                                                        <div className="text-muted-foreground space-y-0.5">
                                                                            <p className="text-foreground font-medium">
                                                                                {order.shippingAddress.firstName} {order.shippingAddress.lastName}
                                                                            </p>
                                                                            <p>{order.shippingAddress.addressLine1}</p>
                                                                            {order.shippingAddress.addressLine2 && <p>{order.shippingAddress.addressLine2}</p>}
                                                                            <p>
                                                                                {order.shippingAddress.city}, {order.shippingAddress.state} {order.shippingAddress.postalCode}
                                                                                {order.shippingAddress.country ? ` (${order.shippingAddress.country})` : ''}
                                                                            </p>
                                                                            {order.shippingAddress.mobile && <p>Tel: {order.shippingAddress.mobile}</p>}
                                                                        </div>
                                                                    ) : (
                                                                        <p className="text-muted-foreground">No shipping details recorded.</p>
                                                                    )}
                                                                </div>
                                                                <div className="space-y-1.5">
                                                                    <p className="font-semibold text-foreground uppercase tracking-wider">Line Items</p>
                                                                    {order.items && order.items.length > 0 ? (
                                                                        <ul className="space-y-1">
                                                                            {order.items.map((item) => (
                                                                                <li key={item.id} className="flex justify-between gap-2">
                                                                                    <span className="text-foreground">
                                                                                        {item.productNameAtPurchase} &times; {item.quantity}
                                                                                    </span>
                                                                                    <span className="font-medium whitespace-nowrap">
                                                                                        {formatCurrency(item.priceAtPurchase * item.quantity, order.currency)}
                                                                                    </span>
                                                                                </li>
                                                                            ))}
                                                                        </ul>
                                                                    ) : (
                                                                        <p className="text-muted-foreground">No items recorded.</p>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        </motion.div>
                                                    </TableCell>
                                                </TableRow>
                                            )}
                                        </AnimatePresence>
                                    </React.Fragment>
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

            <AlertDialog open={Boolean(refundTarget)} onOpenChange={(open) => { if (!open && !isRefunding) setRefundTarget(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Issue Full Stripe Refund?</AlertDialogTitle>
                        <AlertDialogDescription>
                            {refundTarget && (
                                <>
                                    This will refund{' '}
                                    <strong>
                                        {formatCurrency(
                                            Number(refundTarget.totalAmount) - Number(refundTarget.refundedAmount || 0),
                                            refundTarget.currency
                                        )}
                                    </strong>{' '}
                                    via Stripe for order <span className="font-mono">{refundTarget.id.split('-')[0]}</span>.
                                    {refundTarget.status === 'processing'
                                        ? ' Because the order has not shipped yet, it will also be marked cancelled and reserved inventory will be restocked.'
                                        : ' This action cannot be undone.'}
                                </>
                            )}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={isRefunding}>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            onClick={(e) => {
                                e.preventDefault();
                                handleConfirmRefund();
                            }}
                            disabled={isRefunding}
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        >
                            {isRefunding ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : null}
                            Confirm Refund
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}

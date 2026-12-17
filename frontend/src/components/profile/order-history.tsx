'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { apiClient } from '@/lib/api';
import { formatCurrency } from '@/lib/utils';
import { toast } from 'sonner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ChevronDown, ChevronUp, ChevronLeft, ChevronRight } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import Image from 'next/image';
import { motion, AnimatePresence } from 'framer-motion';

interface OrderItem {
  id: string;
  productId: string;
  quantity: number;
  priceAtPurchase: number;
  productNameAtPurchase: string;
  images?: string[];
}

interface Order {
  id: string;
  totalAmount: number;
  refundedAmount?: number;
  currency?: string;
  status: 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled';
  paymentStatus?: string;
  createdAt: string;
  shippingAddress: any;
  items: OrderItem[];
}

export function OrderHistory() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);

  const fetchOrders = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await apiClient.get('/profile/orders', {
        params: { page, limit: 10 },
      });
      if (Array.isArray(response.data)) {
        setOrders(response.data);
        setTotalPages(1);
      } else {
        setOrders(response.data.orders || []);
        setTotalPages(response.data.totalPages || 1);
      }
    } catch (error) {
      console.error('Failed to fetch orders', error);
      toast.error('Failed to load order history');
    } finally {
      setIsLoading(false);
    }
  }, [page]);

  useEffect(() => {
    fetchOrders();
  }, [fetchOrders]);

  const toggleExpand = (orderId: string) => {
    setExpandedOrderId((prev) => (prev === orderId ? null : orderId));
  };

  const getStatusBadge = (status: string, paymentStatus?: string) => {
    if (paymentStatus === 'disputed') {
      return <Badge variant="destructive">Disputed</Badge>;
    }
    if (paymentStatus === 'refund_required') {
      return <Badge variant="destructive">Refund Pending</Badge>;
    }
    if (paymentStatus === 'refunded') {
      return <Badge variant="secondary">Refunded</Badge>;
    }
    if (paymentStatus === 'partially_refunded') {
      return <Badge className="bg-amber-600 text-white">Partially Refunded</Badge>;
    }
    if (paymentStatus === 'processing') {
      return <Badge className="bg-blue-600 text-white">Payment Processing</Badge>;
    }
    switch (status) {
      case 'pending': return <Badge variant="secondary">Pending</Badge>;
      case 'processing': return <Badge variant="default" className="bg-blue-500">Processing</Badge>;
      case 'shipped': return <Badge variant="default" className="bg-amber-500">Shipped</Badge>;
      case 'delivered': return <Badge variant="default" className="bg-green-600">Delivered</Badge>;
      case 'cancelled': return <Badge variant="destructive">Cancelled</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  };

  if (isLoading) {
    return (
      <Card className="animate-pulse">
        <CardHeader>
          <Skeleton className="h-6 w-40 mb-2" />
          <Skeleton className="h-4 w-64" />
        </CardHeader>
        <CardContent>
          <div className="rounded-md border p-4 space-y-4">
            <div className="flex justify-between border-b pb-4">
              <Skeleton className="h-4 w-1/5" />
              <Skeleton className="h-4 w-1/5" />
              <Skeleton className="h-4 w-1/5" />
              <Skeleton className="h-4 w-1/5" />
            </div>
            {[1, 2, 3].map((i) => (
              <div key={i} className="flex justify-between items-center py-4 border-b last:border-0 border-muted">
                <Skeleton className="h-4 w-1/6" />
                <Skeleton className="h-4 w-1/6" />
                <Skeleton className="h-4 w-1/6" />
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    );
  }

  if (orders.length === 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Order History</CardTitle>
          <CardDescription>You haven&apos;t placed any orders yet.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const renderOrderDetails = (order: Order) => (
    <div className="p-4 md:pl-8 md:border-l-4 md:border-l-primary bg-muted/30 md:bg-transparent">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h4 className="font-semibold text-sm">Order Items</h4>
      </div>
      <div className="space-y-3">
        {order.items.length > 0 ? order.items.map((item) => (
          <div key={item.id} className="flex justify-between items-center text-sm">
            <div className="flex gap-4 items-center">
              <div className="relative w-12 h-12 bg-neutral-50 border rounded-md flex items-center justify-center overflow-hidden">
                {item.images && item.images.length > 0 ? (
                  <Image
                    src={item.images[0]}
                    alt={item.productNameAtPurchase || 'Product image'}
                    fill
                    className="object-cover"
                    sizes="(max-width: 640px) 48px, 48px"
                  />
                ) : (
                  <span className="text-[10px] text-muted-foreground">No Image</span>
                )}
              </div>
              <div>
                <p className="font-medium">{item.productNameAtPurchase}</p>
                <p className="text-muted-foreground text-xs">Qty: {item.quantity} &times; {formatCurrency(item.priceAtPurchase, order.currency)}</p>
              </div>
            </div>
            <div className="font-semibold">
              {formatCurrency(item.priceAtPurchase * item.quantity, order.currency)}
            </div>
          </div>
        )) : (
          <p className="text-sm text-muted-foreground">No items found for this order.</p>
        )}
      </div>
      <div className="mt-4 pt-4 border-t text-sm flex flex-wrap justify-between gap-2">
        <div>
          <span className="font-medium">Shipping Address: </span>
          <span className="text-muted-foreground">
            {order.shippingAddress?.addressLine1}
            {order.shippingAddress?.addressLine2 ? `, ${order.shippingAddress.addressLine2}` : ''}, {order.shippingAddress?.city}
            {order.shippingAddress?.country ? ` (${order.shippingAddress.country})` : ''}
          </span>
        </div>
        {Number(order.refundedAmount || 0) > 0 && (
          <div className="text-xs text-muted-foreground">
            Refunded: <strong>{formatCurrency(Number(order.refundedAmount), order.currency)}</strong>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>Order History</CardTitle>
        <CardDescription>View your recent orders, payment status, and shipping details.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Desktop View */}
        <div className="hidden md:block rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Order ID</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Total Amount</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="w-[50px]"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {orders.map((order) => (
                <React.Fragment key={order.id}>
                  <TableRow
                    className="cursor-pointer hover:bg-muted/50 transition-colors"
                    onClick={() => toggleExpand(order.id)}
                  >
                    <TableCell className="font-medium text-xs font-mono">{order.id.split('-')[0]}...</TableCell>
                    <TableCell>{new Date(order.createdAt).toLocaleDateString()}</TableCell>
                    <TableCell>{formatCurrency(order.totalAmount, order.currency)}</TableCell>
                    <TableCell>{getStatusBadge(order.status, order.paymentStatus)}</TableCell>
                    <TableCell>
                      {expandedOrderId === order.id ? (
                        <ChevronUp className="h-4 w-4 text-muted-foreground" />
                      ) : (
                        <ChevronDown className="h-4 w-4 text-muted-foreground" />
                      )}
                    </TableCell>
                  </TableRow>
                  <AnimatePresence initial={false}>
                    {expandedOrderId === order.id && (
                      <TableRow className="bg-muted/30 border-0">
                        <TableCell colSpan={5} className="p-0 border-b-0">
                          <motion.div
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: 'auto', opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.3, ease: "easeInOut" }}
                            className="overflow-hidden"
                          >
                            {renderOrderDetails(order)}
                          </motion.div>
                        </TableCell>
                      </TableRow>
                    )}
                  </AnimatePresence>
                </React.Fragment>
              ))}
            </TableBody>
          </Table>
        </div>

        {/* Mobile View */}
        <div className="md:hidden space-y-4">
          {orders.map((order) => (
            <div key={`mobile-${order.id}`} className="border rounded-lg overflow-hidden bg-card">
              <div
                className="p-4 cursor-pointer hover:bg-muted/50 transition-colors"
                onClick={() => toggleExpand(order.id)}
              >
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <p className="font-medium text-sm font-mono">Order #{order.id.split('-')[0]}</p>
                    <p className="text-xs text-muted-foreground">{new Date(order.createdAt).toLocaleDateString()}</p>
                  </div>
                  {getStatusBadge(order.status, order.paymentStatus)}
                </div>
                <div className="flex justify-between items-center mt-4">
                  <p className="font-semibold">{formatCurrency(order.totalAmount, order.currency)}</p>
                  {expandedOrderId === order.id ? (
                    <ChevronUp className="h-4 w-4 text-muted-foreground" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-muted-foreground" />
                  )}
                </div>
              </div>

              <AnimatePresence initial={false}>
                {expandedOrderId === order.id && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.3, ease: "easeInOut" }}
                    className="overflow-hidden border-t"
                  >
                    {renderOrderDetails(order)}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          ))}
        </div>

        {totalPages > 1 && (
          <div className="flex items-center justify-between pt-2">
            <span className="text-xs text-muted-foreground">
              Page {page} of {totalPages}
            </span>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="w-4 h-4 mr-1" />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next
                <ChevronRight className="w-4 h-4 ml-1" />
              </Button>
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

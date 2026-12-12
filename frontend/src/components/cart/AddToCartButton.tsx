'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { useCartStore } from '@/store/cart';
import { useStaffAuthStore } from '@/store/staffAuth';
import { Loader2, ShoppingCart, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';

interface AddToCartButtonProps {
  productId: string;
  stock: number;
  className?: string;
}

export function AddToCartButton({ productId, stock, className }: AddToCartButtonProps) {
  const { addToCart } = useCartStore();
  const { staff, isAuthenticated: isStaffAuthenticated } = useStaffAuthStore();
  const [mounted, setMounted] = useState(false);
  const [isAdding, setIsAdding] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleAdd = async () => {
    if (stock <= 0) return;
    
    setIsAdding(true);
    try {
      await addToCart(productId, 1);
      toast.success('Added to cart', {
        description: 'Your item has been added successfully.'
      });
    } catch (error: any) {
      toast.error('Failed to add item', {
        description: error.response?.data?.error || 'Please try again later.'
      });
    } finally {
      setIsAdding(false);
    }
  };

  if (mounted && isStaffAuthenticated && staff) {
    return (
      <Button 
        disabled
        variant="outline"
        className={`w-full text-xs font-medium border-dashed border-amber-500/40 text-amber-600 dark:text-amber-400 bg-amber-500/5 ${className || ''}`}
        size="lg"
      >
        <ShieldCheck className="mr-1.5 h-4 w-4" />
        Staff Preview (Stock: {stock})
      </Button>
    );
  }

  return (
    <Button 
      onClick={handleAdd}
      disabled={isAdding || stock <= 0}
      className={`w-full ${className || ''}`}
      size="lg"
    >
      {isAdding ? (
        <>
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Adding...
        </>
      ) : stock <= 0 ? (
        'Out of Stock'
      ) : (
        <>
          <ShoppingCart className="mr-2 h-4 w-4" />
          Add to Cart
        </>
      )}
    </Button>
  );
}

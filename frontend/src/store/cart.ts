import { create } from 'zustand';
import { apiClient } from '@/lib/api';

export interface CartItem {
  product_id: string;
  name: string;
  price: number;
  stock_quantity: number;
  max_per_order?: number | null;
  quantity: number;
  images?: string[];
}

interface CartState {
  items: CartItem[];
  isOpen: boolean;
  guestSessionId: string | null;
  hasPendingUpdates: boolean;
  setIsOpen: (isOpen: boolean) => void;
  setItems: (items: CartItem[]) => void;
  getGuestSessionId: () => string | null;
  fetchCart: () => Promise<void>;
  addToCart: (productId: string, quantity: number) => Promise<void>;
  updateQuantity: (productId: string, quantity: number) => Promise<void>;
  flushPendingUpdates: () => Promise<void>;
  removeFromCart: (productId: string) => Promise<void>;
  clearCart: () => Promise<void>;
}

interface PendingQuantityUpdate {
  timer: ReturnType<typeof setTimeout>;
  quantity: number;
  previousItems: CartItem[];
  resolvers: Array<{ resolve: () => void; reject: (err: unknown) => void }>;
}

const pendingQuantityUpdates = new Map<string, PendingQuantityUpdate>();
const inFlightQuantityPromises = new Set<Promise<void>>();

export const useCartStore = create<CartState>((set, get) => {
  const syncPendingFlag = () => {
    set({
      hasPendingUpdates: pendingQuantityUpdates.size > 0 || inFlightQuantityPromises.size > 0,
    });
  };

  const commitQuantityUpdate = (productId: string): Promise<void> => {
    const entry = pendingQuantityUpdates.get(productId);
    if (!entry) return Promise.resolve();

    clearTimeout(entry.timer);
    pendingQuantityUpdates.delete(productId);

    const requestPromise = (async () => {
      try {
        const sessionId = get().getGuestSessionId();
        const res = await apiClient.put('/cart/update', {
          item: { productId, quantity: entry.quantity },
          guestSessionId: sessionId,
        });

        const updatedItem = res.data?.updatedItem;
        if (updatedItem && updatedItem.quantity !== entry.quantity) {
          set((state) => ({
            items: state.items.map((item) =>
              item.product_id === productId ? { ...item, quantity: updatedItem.quantity } : item
            ),
          }));
        }

        entry.resolvers.forEach((r) => r.resolve());
      } catch (error) {
        console.error('Failed to update quantity', error);
        set({ items: entry.previousItems });
        entry.resolvers.forEach((r) => r.reject(error));
      }
    })();

    inFlightQuantityPromises.add(requestPromise);
    syncPendingFlag();

    requestPromise.finally(() => {
      inFlightQuantityPromises.delete(requestPromise);
      syncPendingFlag();
    });

    return requestPromise;
  };

  return {
    items: [],
    isOpen: false,
    guestSessionId: null,
    hasPendingUpdates: false,
    setIsOpen: (isOpen) => set({ isOpen }),
    setItems: (items) => set({ items }),
    getGuestSessionId: () => {
      if (typeof window !== 'undefined') {
        let sessionId = localStorage.getItem('guest_session_id');
        if (!sessionId || !/^[0-9a-f]{64}$/i.test(sessionId)) {
          // Generate cryptographically secure 32-byte hex string
          const array = new Uint8Array(32);
          window.crypto.getRandomValues(array);
          sessionId = Array.from(array, (byte) => byte.toString(16).padStart(2, '0')).join('');
          localStorage.setItem('guest_session_id', sessionId);
        }
        return sessionId;
      }
      return null;
    },
    fetchCart: async () => {
      try {
        const sessionId = get().getGuestSessionId();
        const res = await apiClient.get('/cart', {
          params: { guestSessionId: sessionId },
        });
        set({ items: res.data });
      } catch (error) {
        console.error('Failed to fetch cart', error);
      }
    },
    addToCart: async (productId: string, quantity: number) => {
      try {
        const sessionId = get().getGuestSessionId();
        await apiClient.post('/cart/add', {
          item: { productId, quantity },
          guestSessionId: sessionId,
        });
        await get().fetchCart();
      } catch (error) {
        console.error('Failed to add to cart', error);
        throw error;
      }
    },
    updateQuantity: async (productId: string, quantity: number) => {
      const existing = pendingQuantityUpdates.get(productId);
      const previousItems = existing ? existing.previousItems : get().items;

      // Optimistic UI Update (immediate)
      set((state) => ({
        items: state.items.map((item) =>
          item.product_id === productId ? { ...item, quantity } : item
        ),
      }));

      if (existing) {
        clearTimeout(existing.timer);
      }

      return new Promise<void>((resolve, reject) => {
        const resolvers = existing ? [...existing.resolvers, { resolve, reject }] : [{ resolve, reject }];
        const timer = setTimeout(() => {
          void commitQuantityUpdate(productId);
        }, 500);

        pendingQuantityUpdates.set(productId, {
          timer,
          quantity,
          previousItems,
          resolvers,
        });
        syncPendingFlag();
      });
    },
    flushPendingUpdates: async () => {
      const productIds = Array.from(pendingQuantityUpdates.keys());
      const flushed = productIds.map((pid) => commitQuantityUpdate(pid));
      await Promise.allSettled([...flushed, ...Array.from(inFlightQuantityPromises)]);
    },
    removeFromCart: async (productId: string) => {
      // Cancel any pending debounced update for the item being removed
      const existing = pendingQuantityUpdates.get(productId);
      if (existing) {
        clearTimeout(existing.timer);
        pendingQuantityUpdates.delete(productId);
        existing.resolvers.forEach((r) => r.resolve());
        syncPendingFlag();
      }

      const previousItems = get().items;
      set({ items: previousItems.filter((item) => item.product_id !== productId) });

      try {
        const sessionId = get().getGuestSessionId();
        await apiClient.delete(`/cart/remove/${productId}`, {
          params: { guestSessionId: sessionId },
        });
      } catch (error) {
        set({ items: previousItems });
        console.error('Failed to remove item', error);
        throw error;
      }
    },
    clearCart: async () => {
      for (const [, entry] of pendingQuantityUpdates) {
        clearTimeout(entry.timer);
        entry.resolvers.forEach((r) => r.resolve());
      }
      pendingQuantityUpdates.clear();
      syncPendingFlag();

      try {
        const sessionId = get().getGuestSessionId();
        await apiClient.delete('/cart/clear', {
          params: { guestSessionId: sessionId },
        });
        set({ items: [] });
      } catch (error) {
        console.error('Failed to clear cart', error);
      }
    },
  };
});

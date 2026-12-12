import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { apiClient } from '../lib/api';

export interface User {
  id: string;
  role: string;
  avatarUrl?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string;
}

interface AuthState {
  isAuthenticated: boolean;
  user: User | null;
  setAuth: (user: User | null) => void;
  updateUser: (data: Partial<User>) => void;
  logout: () => Promise<void>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      isAuthenticated: false,
      user: null,
      setAuth: (user) => set({ isAuthenticated: !!user, user }),
      updateUser: (data) => set((state) => ({ user: state.user ? { ...state.user, ...data } : null })),
      logout: async () => {
        // Clear local state first so persisted localStorage updates synchronously before any redirect
        set({ isAuthenticated: false, user: null });
        try {
          await apiClient.post('/auth/logout', undefined, { timeout: 3000 });
        } catch (error) {
          // Ignore network or backend errors on logout; local state is already cleared
        }
      },
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => localStorage), 
    }
  )
);

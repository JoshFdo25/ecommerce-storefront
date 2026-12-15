import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { apiClient } from '../lib/api';

export interface StaffUser {
  id: string;
  email: string;
  role: 'manager' | 'admin';
  permissions?: string[];
  avatarUrl?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  totpEnabled?: boolean;
}

export const hasPermission = (staff: StaffUser | null, permission: string): boolean => {
  if (!staff) return false;
  if (staff.role === 'admin') return true;
  return Array.isArray(staff.permissions) && staff.permissions.includes(permission);
};

interface StaffAuthState {
  isAuthenticated: boolean;
  staff: StaffUser | null;
  setStaff: (staff: StaffUser | null) => void;
  updateStaff: (data: Partial<StaffUser>) => void;
  logout: () => Promise<void>;
}

export const useStaffAuthStore = create<StaffAuthState>()(
  persist(
    (set) => ({
      isAuthenticated: false,
      staff: null,
      setStaff: (staff) => set({ isAuthenticated: !!staff, staff }),
      updateStaff: (data) =>
        set((state) => ({ staff: state.staff ? { ...state.staff, ...data } : null })),
      logout: async () => {
        // Clear local state first so persisted localStorage updates synchronously before any redirect
        set({ isAuthenticated: false, staff: null });
        try {
          await apiClient.post('/admin/auth/logout', undefined, { timeout: 3000 });
        } catch (error) {
          // Ignore network or backend errors on logout; local state is already cleared
        }
      },
    }),
    {
      name: 'staff-auth-storage',
      storage: createJSONStorage(() => localStorage),
    }
  )
);

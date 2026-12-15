import axios from 'axios';
import { useAuthStore } from '@/store/auth';
import { useStaffAuthStore } from '@/store/staffAuth';

export const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api/v1',
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

let isRefreshingCustomer = false;
let isRefreshingStaff = false;
let failedCustomerQueue: any[] = [];
let failedStaffQueue: any[] = [];

const processQueue = (queue: any[], error: any, token: string | null = null) => {
  queue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.resolve(token);
    }
  });
};

const AUTH_INTERCEPTOR_EXCLUDED_PATHS = new Set([
  '/auth/refresh',
  '/auth/login',
  '/auth/logout',
  '/admin/auth/refresh',
  '/admin/auth/login',
  '/admin/auth/login/mfa',
  '/admin/auth/logout',
  '/staff/auth/refresh',
  '/staff/auth/login',
  '/staff/auth/login/mfa',
  '/staff/auth/logout',
]);

const isAuthoritativeAuthRejection = (err: unknown): boolean => {
  const status = (err as any)?.response?.status;
  return status === 400 || status === 401 || status === 403;
};

const isAuthExcludedRequest = (url?: string): boolean => {
  if (!url) return false;
  let normalized = url.split('?')[0].replace(/\/+$/, '');
  const apiPrefix = '/api/v1';
  const apiIdx = normalized.indexOf(apiPrefix);
  if (apiIdx !== -1) {
    normalized = normalized.slice(apiIdx + apiPrefix.length);
  }
  if (!normalized.startsWith('/')) {
    normalized = '/' + normalized;
  }
  return AUTH_INTERCEPTOR_EXCLUDED_PATHS.has(normalized);
};

apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    // Avoid infinite loops if login, logout, or refresh itself returns 401
    if (!originalRequest || isAuthExcludedRequest(originalRequest.url)) {
      return Promise.reject(error);
    }

    if (error.response?.status === 401 && !originalRequest._retry) {
      const reqUrl = originalRequest.url || '';
      const errorMessage = error.response?.data?.error;
      const isStaffError = typeof errorMessage === 'string' && /staff/i.test(errorMessage);
      
      const method = (originalRequest.method || 'get').toLowerCase();
      const isMutatingMethod = method !== 'get' && method !== 'head' && method !== 'options';
      const isStaffEndpoint =
        reqUrl.startsWith('/admin') ||
        reqUrl.includes('/admin/') ||
        reqUrl.startsWith('/staff') ||
        reqUrl.includes('/staff/') ||
        reqUrl.startsWith('/catalog/admin') ||
        ((reqUrl.includes('/catalog/products') ||
          reqUrl.includes('/catalog/categories') ||
          reqUrl.includes('/products/')) && isMutatingMethod);

      const isStaffContext = typeof window !== 'undefined' && (
        window.location.pathname.startsWith('/staff') || 
        window.location.pathname.startsWith('/dashboard')
      );

      const isStaffRequest = isStaffError || isStaffEndpoint || isStaffContext;

      if (isStaffRequest) {
        if (isRefreshingStaff) {
          return new Promise((resolve, reject) => {
            failedStaffQueue.push({ resolve, reject });
          })
            .then((token) => {
              originalRequest._retry = true;
              if (token) {
                originalRequest.headers['Authorization'] = 'Bearer ' + token;
              } else if (originalRequest.headers?.['Authorization']) {
                delete originalRequest.headers['Authorization'];
              }
              return apiClient(originalRequest);
            })
            .catch((err) => Promise.reject(err));
        }

        originalRequest._retry = true;
        isRefreshingStaff = true;

        try {
          const { data } = await apiClient.post('/admin/auth/refresh');
          if (data.accessToken) {
            originalRequest.headers['Authorization'] = 'Bearer ' + data.accessToken;
          } else if (originalRequest.headers?.['Authorization']) {
            delete originalRequest.headers['Authorization'];
          }
          if (data.staff) {
            useAuthStore.getState().setAuth(null);
            useStaffAuthStore.getState().setStaff(data.staff);
          }
          processQueue(failedStaffQueue, null, data.accessToken ?? null);
          failedStaffQueue = [];
          return apiClient(originalRequest);
        } catch (err) {
          processQueue(failedStaffQueue, err, null);
          failedStaffQueue = [];
          if (isAuthoritativeAuthRejection(err)) {
            await useStaffAuthStore.getState().logout();
            if (typeof window !== 'undefined' && (
              window.location.pathname.startsWith('/staff') || 
              window.location.pathname.startsWith('/dashboard')
            )) {
              window.location.href = '/staff/login';
            }
          }
          return Promise.reject(err);
        } finally {
          isRefreshingStaff = false;
        }
      } else {
        // Customer Request
        if (isRefreshingCustomer) {
          return new Promise((resolve, reject) => {
            failedCustomerQueue.push({ resolve, reject });
          })
            .then((token) => {
              originalRequest._retry = true;
              if (token) {
                originalRequest.headers['Authorization'] = 'Bearer ' + token;
              } else if (originalRequest.headers?.['Authorization']) {
                delete originalRequest.headers['Authorization'];
              }
              return apiClient(originalRequest);
            })
            .catch((err) => Promise.reject(err));
        }

        originalRequest._retry = true;
        isRefreshingCustomer = true;

        try {
          const guestSessionId = typeof window !== 'undefined' ? localStorage.getItem('guest_session_id') : null;
          const { data } = await apiClient.post('/auth/refresh', {
            guestSessionId: guestSessionId || undefined,
          });
          if (data.accessToken) {
            originalRequest.headers['Authorization'] = 'Bearer ' + data.accessToken;
          } else if (originalRequest.headers?.['Authorization']) {
            delete originalRequest.headers['Authorization'];
          }
          if (data.user) {
            useStaffAuthStore.getState().setStaff(null);
            useAuthStore.getState().setAuth(data.user);
          }
          processQueue(failedCustomerQueue, null, data.accessToken ?? null);
          failedCustomerQueue = [];
          return apiClient(originalRequest);
        } catch (err) {
          processQueue(failedCustomerQueue, err, null);
          failedCustomerQueue = [];
          if (isAuthoritativeAuthRejection(err)) {
            await useAuthStore.getState().logout();
            if (typeof window !== 'undefined' && window.location.pathname.startsWith('/profile')) {
              window.location.href = '/login';
            }
          }
          return Promise.reject(err);
        } finally {
          isRefreshingCustomer = false;
        }
      }
    }

    return Promise.reject(error);
  }
);

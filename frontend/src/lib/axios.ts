import axios from 'axios';
import { isSessionExpired, refreshSession } from '@/lib/session';
import { useAuthStore } from '@/store/authStore';

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL as string,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
  timeout: 30_000,
});

// A 401 from these means "bad credentials", not "the access token expired".
const NO_REFRESH = /\/v1\/auth\/(login|signup|refresh|forgot-password|google\/)/;

api.interceptors.request.use((config) => {
  const { session } = useAuthStore.getState();
  if (session?.access_token) {
    config.headers.Authorization = `Bearer ${session.access_token}`;
  }
  return config;
});

api.interceptors.response.use(
  (res) => {
    if (res.data?.data !== undefined) {
      return { ...res, data: { ...res.data.data, meta: res.data.meta } };
    }
    return res;
  },
  async (error) => {
    const orig = error.config as (typeof error.config & { _retry?: boolean }) | undefined;

    if (
      error.response?.status === 401 && orig && !orig._retry
      && orig.headers?.Authorization && !NO_REFRESH.test(orig.url ?? '')
    ) {
      orig._retry = true;
      try {
        const token = await refreshSession();
        orig.headers.Authorization = `Bearer ${token}`;
        return api(orig);
      } catch (refreshError) {
        // A network or server fault keeps the session; the original request just fails.
        if (isSessionExpired(refreshError)) {
          const { expireSession } = await import('@/lib/logout');
          expireSession();
        }
      }
    }

    return Promise.reject(error);
  }
);

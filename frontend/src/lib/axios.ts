import axios from 'axios';
import { parseApiError } from '@/utils/errors';

/**
 * Development-only diagnostics. Never logs request/response bodies or headers:
 * they carry credentials, tokens and personal financial data, and anything
 * written to the console is visible to browser extensions, shared screens and
 * bug-report screenshots. Nothing is logged at all in production builds.
 */
function devLog(label: string, details: Record<string, unknown>): void {
  if (import.meta.env.DEV) console.debug(label, details);
}

const target = (c?: { baseURL?: string; url?: string }) => `${c?.baseURL ?? ''}${c?.url ?? ''}`;

export const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL as string,
  headers: { 'Content-Type': 'application/json' },
  withCredentials: true,
  timeout: 30_000,
});

api.interceptors.request.use(async (config) => {
  const { useAuthStore } = await import('@/store/authStore');
  const { session } = useAuthStore.getState();
  if (session?.access_token) {
    config.headers.Authorization = `Bearer ${session.access_token}`;
  }

  devLog('[API]', { method: config.method?.toUpperCase(), url: target(config) });

  return config;
});

api.interceptors.response.use(
  (res) => {
    devLog('[API]', { url: target(res.config), status: res.status });
    if (res.data?.data !== undefined) {
      return { ...res, data: { ...res.data.data, meta: res.data.meta } };
    }
    return res;
  },
  async (error) => {
    const orig = error.config as typeof error.config & { _retry?: boolean };

    // `responseReceived: false` with a request made means CORS, a network failure, or no server.
    devLog('[API Error]', {
      method: orig?.method?.toUpperCase(),
      url: target(orig),
      status: error.response?.status,
      code: error.code,
      responseReceived: !!error.response,
    });

    if (error.response?.status === 401 && !orig._retry) {
      orig._retry = true;
      try {
        const { useAuthStore } = await import('@/store/authStore');
        const { session } = useAuthStore.getState();
        if (!session?.refresh_token) throw new Error('no refresh');
        const { data } = await api.post('/v1/auth/refresh', {
          refresh_token: session.refresh_token,
        });
        useAuthStore.getState().setSession(data.access_token, data.refresh_token);
        orig.headers = orig.headers ?? {};
        orig.headers.Authorization = `Bearer ${data.access_token}`;
        return api(orig);
      } catch {
        const { useAuthStore } = await import('@/store/authStore');
        useAuthStore.getState().clear();
        window.location.href = '/login?reason=session_expired';
      }
    }

    return Promise.reject(error);
  }
);

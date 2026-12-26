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

/**
 * Auth endpoints where a 401 means "bad credentials / bad token", not "session expired".
 * change-password is here because a 401 there is a wrong current password: retrying after a
 * refresh would count a second guess against its limiter.
 */
const CREDENTIAL_ENDPOINT = /^\/v1\/auth\/(login|signup|refresh|session|forgot-password|resend-verification|verify-email|change-password|google\/)/;
const isCredentialEndpoint = (url?: string) => CREDENTIAL_ENDPOINT.test(url ?? '');

const target = (c?: { baseURL?: string; url?: string }) => `${c?.baseURL ?? ''}${c?.url ?? ''}`;

// Leave VITE_API_BASE_URL unset (or empty) in production to call /v1/* on the app's own
// origin, which Vercel proxies to the backend (see vercel.json). The refresh-token cookie
// is SameSite=Strict, so it is only stored when the API answers from the app's own site.
// Set it for local development, where the API runs on another port.
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL as string | undefined) || undefined;

export const api = axios.create({
  baseURL: API_BASE_URL,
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
      // Some endpoints send `meta` beside `data`, others inside it (member and event lists).
      return { ...res, data: { ...res.data.data, meta: res.data.meta ?? res.data.data?.meta } };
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

    // A 401 from a credential endpoint (wrong password, bad code...) is not an expired
    // session; refreshing there would be wrong and the redirect would hide the real error.
    if (error.response?.status === 401 && !orig._retry && !isCredentialEndpoint(orig.url)) {
      orig._retry = true;
      const { useAuthStore } = await import('@/store/authStore');
      const token = await useAuthStore.getState().refreshAccessToken();
      if (token) {
        orig.headers = orig.headers ?? {};
        orig.headers.Authorization = `Bearer ${token}`;
        return api(orig);
      }
      // null + no session left = the server rejected the refresh: really signed out.
      // null + session kept = we just couldn't reach the server: leave the user where they are.
      if (!useAuthStore.getState().session) window.location.href = '/login?reason=session_expired';
    }

    return Promise.reject(error);
  }
);

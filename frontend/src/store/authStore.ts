
// store/authStore.ts
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { User, Membership } from '@/types/models';
import { classifyBootError } from '@/pwa/bootError';
import { queryClient } from '@/lib/queryClient';

// Everything react-query has cached belongs to whoever was signed in. Left in place, the next
// person to sign in on this browser sees it (notifications and workspaces share one cache key
// for every user) until their own requests finish.
function dropCachedServerData() {
  queryClient.clear();
}

let refreshInFlight: Promise<string | null> | null = null;

// The access token lives in memory only (never in localStorage, where any script
// on the page could read it). The refresh token stays in an httpOnly cookie. What
// is persisted is a non-secret "this browser is signed in" flag; a reloaded tab
// uses it to ask the server for a fresh access token with the cookie.
interface Session {
  access_token: string;
  expires_in: number;
}

interface AuthState {
  session: Session | null;
  /** Persisted, non-secret: a session cookie probably exists, so try to restore. */
  hasSession: boolean;
  dbUser: User | null;
  memberships: Membership[];
  setSession: (access_token: string, expires_in?: number) => void;  // No refresh_token param
  setDbUser: (u: User | null, m: Membership[]) => void;
  clear: () => void;
  refreshAccessToken: () => Promise<string | null>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      session: null,
      hasSession: false,
      dbUser: null,
      memberships: [],
      
      setSession: (access_token, expires_in = 3600) => 
        set({ session: { access_token, expires_in }, hasSession: true }),
      
      setDbUser: (dbUser, memberships) => 
        set({ dbUser, memberships }),
      
      clear: () => {
        set({ session: null, hasSession: false, dbUser: null, memberships: [] });
        dropCachedServerData();
      },
      
      // Exchanges the httpOnly refresh cookie for a new access token.
      // Resolves to the new token, or null if it could not be refreshed. Only a
      // server-side rejection ends the session; being offline keeps it.
      refreshAccessToken: () => {
        // Single-flight: the backend rotates the refresh token on every use, so
        // two concurrent refreshes would invalidate each other and log the user out.
        if (!refreshInFlight) {
          refreshInFlight = (async () => {
            try {
              // Same client as every other call: right base URL, credentials, and the
              // { data } envelope unwrapped. (Imported lazily: lib/axios imports this store.)
              const { api } = await import('@/lib/axios');
              const data = await api.post('/v1/auth/refresh').then((r) => r.data as { access_token: string; expires_in?: number });
              if (!data?.access_token) throw new Error('Refresh response had no access token');
              set({ session: { access_token: data.access_token, expires_in: data.expires_in ?? 3600 }, hasSession: true });
              return data.access_token;
            } catch (err) {
              if (classifyBootError(err) === 'auth') get().clear();
              return null;
            } finally {
              refreshInFlight = null;
            }
          })();
        }
        return refreshInFlight;
      },
    }),
    {
      name: 'kith-auth',
      version: 1,
      // Only the flag is written. Older versions stored the access token here;
      // `migrate` turns that into the flag and the token is dropped on the next write.
      partialize: (state) => ({ hasSession: state.hasSession }),
      migrate: (persisted) => {
        const old = persisted as { session?: { access_token?: string } | null; hasSession?: boolean } | null;
        return { hasSession: !!(old?.hasSession || old?.session?.access_token) } as Partial<AuthState> as AuthState;
      },
    }
  )
);



// Keep tabs in step: signing out in one tab signs out all of them. The persisted
// flag lives in localStorage, so other tabs get a `storage` event when it flips to
// false; without this they keep showing the app until the next 401.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== 'kith-auth') return;
    if (!useAuthStore.getState().session) return;
    let stillSignedIn = false;
    try {
      stillSignedIn = !!(e.newValue && JSON.parse(e.newValue)?.state?.hasSession);
    } catch {
      stillSignedIn = false;
    }
    if (stillSignedIn) return;
    useAuthStore.setState({ session: null, hasSession: false, dbUser: null, memberships: [] });
    dropCachedServerData();
    window.location.href = '/login?reason=signed_out';
  });
}

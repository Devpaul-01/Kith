
// store/authStore.ts
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { User, Membership } from '@/types/models';
import { classifyBootError } from '@/pwa/bootError';

let refreshInFlight: Promise<string | null> | null = null;

// ✅ Access token only - refresh token stays in HTTP-only cookie
interface Session {
  access_token: string;
  expires_in: number;
}

interface AuthState {
  session: Session | null;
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
      dbUser: null,
      memberships: [],
      
      setSession: (access_token, expires_in = 3600) => 
        set({ session: { access_token, expires_in } }),
      
      setDbUser: (dbUser, memberships) => 
        set({ dbUser, memberships }),
      
      clear: () => set({ session: null, dbUser: null, memberships: [] }),
      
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
              set({ session: { access_token: data.access_token, expires_in: data.expires_in ?? 3600 } });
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
      // ✅ Only persist access_token (no refresh_token)
      partialize: (state) => ({ 
        session: state.session ? { 
          access_token: state.session.access_token, 
          expires_in: state.session.expires_in 
        } : null 
      }),
    }
  )
);



// Keep tabs in step: signing out in one tab signs out all of them. The persisted
// session lives in localStorage, so other tabs get a `storage` event when it is
// cleared; without this they keep showing the app until the next 401.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key !== 'kith-auth') return;
    if (!useAuthStore.getState().session) return;
    let stillSignedIn = false;
    try {
      stillSignedIn = !!(e.newValue && JSON.parse(e.newValue)?.state?.session);
    } catch {
      stillSignedIn = false;
    }
    if (stillSignedIn) return;
    useAuthStore.setState({ session: null, dbUser: null, memberships: [] });
    window.location.href = '/login?reason=signed_out';
  });
}

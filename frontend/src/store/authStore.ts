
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

/** The user id (`sub`) inside an access token. Read only to compare identities, never to trust. */
function tokenSubject(token: string): string | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const sub = JSON.parse(json)?.sub;
    return typeof sub === 'string' ? sub : null;
  } catch {
    return null;
  }
}

// The refresh cookie is shared by every tab, so when someone signs in as another account in
// one tab, the others would silently start acting as that account while still showing the old
// one (and save into it). When the identity changes, end this tab's session instead.
function endSessionBecauseAccountChanged() {
  useAuthStore.setState({ session: null, hasSession: false, dbUser: null, memberships: [] });
  dropCachedServerData();
  window.location.href = '/login?reason=account_changed';
}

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
  /** Persisted, non-secret: whose session this browser holds, so other tabs can notice a change. */
  userId: string | null;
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
      userId: null,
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
              const shownUserId = get().dbUser?.id;
              const refreshedUserId = tokenSubject(data.access_token);
              if (shownUserId && refreshedUserId && shownUserId !== refreshedUserId) {
                endSessionBecauseAccountChanged();
                return null;
              }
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
      partialize: (state) => ({ hasSession: state.hasSession, userId: state.dbUser?.id ?? null }),
      migrate: (persisted) => {
        const old = persisted as { session?: { access_token?: string } | null; hasSession?: boolean } | null;
        return { hasSession: !!(old?.hasSession || old?.session?.access_token), userId: null } as Partial<AuthState> as AuthState;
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
    const { session, dbUser } = useAuthStore.getState();
    if (!session) return;
    let stillSignedIn = false;
    let otherUserId: string | null = null;
    try {
      const persisted = e.newValue ? JSON.parse(e.newValue)?.state : null;
      stillSignedIn = !!persisted?.hasSession;
      otherUserId = typeof persisted?.userId === 'string' ? persisted.userId : null;
    } catch {
      stillSignedIn = false;
    }
    if (stillSignedIn) {
      // Another tab signed in. Fine if it is the same person; if it is someone else, this tab's
      // cookie now belongs to them, so stop acting for the account this tab is showing.
      if (dbUser?.id && otherUserId && otherUserId !== dbUser.id) endSessionBecauseAccountChanged();
      return;
    }
    useAuthStore.setState({ session: null, hasSession: false, dbUser: null, memberships: [] });
    dropCachedServerData();
    window.location.href = '/login?reason=signed_out';
  });
}

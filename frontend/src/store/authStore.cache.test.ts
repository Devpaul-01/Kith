import { describe, it, expect, beforeEach } from 'vitest';
import { useAuthStore } from './authStore';
import { queryClient } from '@/lib/queryClient';

beforeEach(() => {
  queryClient.clear();
  useAuthStore.setState({ session: { access_token: 'tok', expires_in: 3600 }, hasSession: true, dbUser: { id: 'a' } as never, memberships: [] });
});

// AUTH-13: the next person on a shared browser must not see the previous person's cached data
describe('authStore.clear() and the react-query cache', () => {
  it('drops cached server data when the user is signed out', () => {
    queryClient.setQueryData(['notifications'], [{ id: 'n1', title: "A's private notification" }]);
    queryClient.setQueryData(['workspaces'], [{ id: 'w1' }]);

    useAuthStore.getState().clear();

    expect(queryClient.getQueryData(['notifications'])).toBeUndefined();
    expect(queryClient.getQueryData(['workspaces'])).toBeUndefined();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it('still clears the session state', () => {
    useAuthStore.getState().clear();

    expect(useAuthStore.getState()).toMatchObject({ session: null, hasSession: false, dbUser: null, memberships: [] });
  });
});

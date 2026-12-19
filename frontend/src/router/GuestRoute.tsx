import { useState } from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuthStore } from '@/store/authStore';

/**
 * Pages meant for people who are not signed in (login, sign-up). Someone who is
 * already signed in has no use for them, so they go straight to the app.
 *
 * Only the session present when the page is opened counts. Login and sign-up set the
 * session themselves in the middle of their own flow and then decide where to send
 * the user (invite, workspace picker, return path, profile setup); redirecting on that
 * change would race them.
 */
export function GuestRoute() {
  const [wasSignedIn] = useState(() => !!useAuthStore.getState().session);
  if (wasSignedIn) return <Navigate to="/app/dashboard" replace />;
  return <Outlet />;
}

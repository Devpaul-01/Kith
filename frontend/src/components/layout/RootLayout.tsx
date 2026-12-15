import { Outlet } from 'react-router-dom';
import { PwaPrompts } from '@/components/pwa/PwaPrompts';

/**
 * Wraps every route, so the "new version ready" and "install Kith" notices
 * appear on the landing page, login and registration just as they do inside the app.
 */
export function RootLayout() {
  return (
    <>
      <Outlet />
      <PwaPrompts />
    </>
  );
}

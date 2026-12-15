import { Suspense } from 'react';
import { Outlet } from 'react-router-dom';
import { Toaster } from 'react-hot-toast';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { NetworkStatusBanner } from './NetworkStatusBanner';
import { NotificationDrawer } from '@/components/notifications/NotificationDrawer';
import { PushLifecycle } from '@/components/notifications/PushLifecycle';
import { PushPrompt } from '@/components/notifications/PushPrompt';
import { Spinner } from '@/components/ui/Spinner';

export function AppLayout() {
  return (
    <div
      className="flex h-dvh overflow-hidden bg-surface-page"
      // viewport-fit=cover draws under the notch / home indicator in the installed app; keep content clear of them.
      style={{ paddingLeft: 'env(safe-area-inset-left)', paddingRight: 'env(safe-area-inset-right)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <NetworkStatusBanner />
      <Sidebar />
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <Header />
        <main tabIndex={0} aria-label="Main content" className="flex-1 overflow-y-auto focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
          <Suspense fallback={<div className="flex h-64 items-center justify-center"><Spinner size="lg" /></div>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
      <NotificationDrawer />
      <PushLifecycle />
      <PushPrompt />
      <Toaster position="top-right" toastOptions={{ style: { borderRadius: '12px', fontSize: '14px' } }} />
    </div>
  );
}
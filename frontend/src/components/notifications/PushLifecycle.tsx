import { usePushLifecycle } from '@/hooks/usePushLifecycle';

/** Mount once inside the signed-in layout. Renders nothing. */
export function PushLifecycle() {
  usePushLifecycle();
  return null;
}

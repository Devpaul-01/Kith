import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const NEAR_BOTTOM = 80;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * Keeps a scrolling list pinned to its newest content unless the reader has
 * scrolled up, and holds their place when older messages are added above.
 */
export function useStickToBottom(options: { firstKey: string; version: string; forceKey: string }) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const restore = useRef<{ height: number; firstKey: string } | null>(null);
  const [showJump, setShowJump] = useState(false);

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    setShowJump(false);
    if (smooth && !reducedMotion() && el.scrollTo) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    else el.scrollTop = el.scrollHeight;
  }, []);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM;
    if (pinned.current) setShowJump(false);
  }, []);

  /** Call just before asking for older messages. */
  const holdPosition = useCallback(() => {
    const el = scroller.current;
    if (el) restore.current = { height: el.scrollHeight, firstKey: options.firstKey };
  }, [options.firstKey]);

  const seen = useRef(options.version);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const changed = seen.current !== options.version;
    seen.current = options.version;
    if (restore.current && restore.current.firstKey !== options.firstKey) {
      el.scrollTop += el.scrollHeight - restore.current.height;
      restore.current = null;
      return;
    }
    if (pinned.current) el.scrollTop = el.scrollHeight;
    else if (changed) setShowJump(true);
  }, [options.version, options.firstKey]);

  // Sending always returns to the bottom.
  useLayoutEffect(() => { if (options.forceKey) toBottom(); }, [options.forceKey, toBottom]);

  // Content that grows without a new message, such as a card loading its status.
  useEffect(() => {
    if (!content.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (pinned.current && !restore.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight;
    });
    observer.observe(content.current);
    if (scroller.current) observer.observe(scroller.current);
    return () => observer.disconnect();
  }, []);

  return { scroller, content, onScroll, showJump, jump: () => toBottom(true), holdPosition };
}

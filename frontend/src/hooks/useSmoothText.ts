import { useEffect, useRef, useState } from 'react';

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Frames to catch up on whatever has arrived: about 130ms at 60fps. */
const CATCH_UP_FRAMES = 8;

/**
 * Reveals streamed text a few characters per frame instead of in network-sized
 * jumps. The pace adapts to the backlog, so it never trails the stream by more
 * than a few frames, and it never holds text back once streaming ends.
 */
export function useSmoothText(target: string, streaming: boolean): string {
  const [shown, setShown] = useState(target);
  const length = useRef(target.length);
  const frame = useRef<number | null>(null);
  const latest = useRef(target);
  latest.current = target;

  useEffect(() => {
    const stop = () => { if (frame.current !== null) cancelAnimationFrame(frame.current); frame.current = null; };
    // A reset (the model started over) or a finished reply shows everything at once.
    if (!streaming || reducedMotion() || target.length < length.current || typeof requestAnimationFrame === 'undefined') {
      stop();
      length.current = target.length;
      setShown(target);
      return stop;
    }
    const tick = () => {
      const goal = latest.current;
      const backlog = goal.length - length.current;
      if (backlog <= 0) { frame.current = null; return; }
      length.current += Math.max(1, Math.ceil(backlog / CATCH_UP_FRAMES));
      setShown(goal.slice(0, length.current));
      frame.current = requestAnimationFrame(tick);
    };
    // Every run owns its frame and cancels it on cleanup, so a re-run (new text,
    // or React's development double-mount) never finds a stale frame id and stalls.
    stop();
    frame.current = requestAnimationFrame(tick);
    return stop;
  }, [target, streaming]);

  return streaming ? shown : target;
}

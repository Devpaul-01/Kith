import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/utils/cn';

interface Props extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  wrapperClassName?: string;
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/**
 * A single row that scrolls sideways and says so: an arrow and a fade appear on each side
 * that has more, and the selected item (`aria-selected="true"`) is brought into view.
 */
export function ScrollRow({ children, className, wrapperClassName, ...props }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft > 1;
    const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);

  // After every render: tabs can appear or change selection without the box resizing.
  useEffect(measure);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure]);

  const selectedKey = ref.current?.querySelector('[aria-selected="true"]')?.textContent;
  useEffect(() => {
    const el = ref.current;
    const selected = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!el || !selected) return;
    const left = selected.offsetLeft - el.offsetLeft;
    const right = left + selected.offsetWidth;
    // Only the row moves. scrollIntoView() would scroll the page as well.
    if (left < el.scrollLeft) el.scrollLeft = Math.max(0, left - 40);
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth + 40;
    measure();
  }, [selectedKey, edges.end, measure]);

  const nudge = (direction: 1 | -1) =>
    ref.current?.scrollBy({ left: direction * ref.current.clientWidth * 0.6, behavior: reducedMotion() ? 'auto' : 'smooth' });

  return (
    <div className={cn('relative min-w-0', wrapperClassName)}>
      <div
        ref={ref}
        onScroll={measure}
        className={cn('flex overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', className)}
        {...props}
      >
        {children}
      </div>
      {/* Pointer-only helpers: keyboard users reach every item by tabbing, which scrolls it into view. */}
      {(['start', 'end'] as const).map((side) =>
        edges[side] ? (
          <button
            key={side}
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            data-testid={`scroll-${side}`}
            onClick={() => nudge(side === 'end' ? 1 : -1)}
            className={cn(
              'absolute inset-y-0 flex w-10 items-center from-surface-page via-surface-page/90 to-transparent text-text-secondary',
              side === 'end' ? 'right-0 justify-end bg-gradient-to-l' : 'left-0 justify-start bg-gradient-to-r',
            )}
          >
            {side === 'end' ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
          </button>
        ) : null,
      )}
    </div>
  );
}

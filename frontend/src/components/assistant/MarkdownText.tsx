// Assistant text is model- and user-influenced: no HTML, no images, and only
// http(s) links.
//
// While a reply streams, it is split into top-level blocks. Finished blocks are
// memoised and never re-render; only the newest block is parsed again as text
// arrives, after its unfinished syntax is repaired (see markdown/blocks.ts).
// The saved reply renders through the same path, so the moment a stream
// finishes nothing on screen moves.
import { Check, Copy } from 'lucide-react';
import { Children, isValidElement, memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useSmoothText } from '@/hooks/useSmoothText';
import { cn } from '@/utils/cn';
import { repairTail, splitBlocks } from './markdown/blocks';

const ALLOWED = [
  'p', 'strong', 'em', 'ul', 'ol', 'li', 'code', 'pre', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a', 'h1', 'h2', 'h3', 'h4', 'hr', 'br', 'del', 'input',
];

export function safeUrl(url: string): string {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : '';
  } catch {
    return '';
  }
}

const hostOf = (href: string) => {
  try { return new URL(href).hostname; } catch { return ''; }
};

const textOf = (node: ReactNode): string => Children.toArray(node).map((child) => {
  if (typeof child === 'string' || typeof child === 'number') return String(child);
  if (isValidElement<{ children?: ReactNode }>(child)) return textOf(child.props.children);
  return '';
}).join('');

/** A code block with a copy button; long lines scroll inside it. */
function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(textOf(children).replace(/\n$/, ''));
      setCopied(true);
    } catch { /* The button simply does not confirm. */ }
  };
  return (
    <div className="group/code relative my-4 min-w-0 rounded-xl border border-border bg-slate-50 first:mt-0 last:mb-0">
      <pre tabIndex={0} className="overflow-x-auto px-4 py-3 pr-12 font-mono text-[13px] leading-6 text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40 [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[13px]">
        {children}
      </pre>
      <button type="button" onClick={() => void copy()} aria-label={copied ? 'Copied' : 'Copy code'}
        className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-lg text-text-secondary opacity-0 transition-opacity hover:bg-white hover:text-text-primary focus:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 group-hover/code:opacity-100 [@media(pointer:coarse)]:opacity-100">
        {copied ? <Check size={14} aria-hidden="true" className="text-success" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}

/** A table scrolls sideways inside its frame, with an edge shadow while more is hidden. */
function Table({ children }: { children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = frame.current;
    if (!el) return undefined;
    const update = () => setMore({
      left: el.scrollLeft > 1,
      right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1,
    });
    update();
    el.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(el);
    return () => { el.removeEventListener('scroll', update); observer?.disconnect(); };
  }, []);
  return (
    <div className="relative my-4 min-w-0 first:mt-0 last:mb-0">
      <div ref={frame} className="overflow-x-auto rounded-xl border border-border bg-surface-card focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        tabIndex={0} role="region" aria-label="Table">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
      <span aria-hidden="true" className={cn('pointer-events-none absolute inset-y-px left-px w-6 rounded-l-xl bg-gradient-to-r from-slate-900/[0.06] to-transparent transition-opacity', more.left ? 'opacity-100' : 'opacity-0')} />
      <span aria-hidden="true" className={cn('pointer-events-none absolute inset-y-px right-px w-6 rounded-r-xl bg-gradient-to-l from-slate-900/[0.06] to-transparent transition-opacity', more.right ? 'opacity-100' : 'opacity-0')} />
    </div>
  );
}

const align = (style?: React.CSSProperties) => (style?.textAlign === 'right' ? 'text-right' : style?.textAlign === 'center' ? 'text-center' : 'text-left');

const components: Components = {
  p: ({ children }) => <p className="my-3 first:mt-0 last:mb-0">{children}</p>,
  h1: ({ children }) => <h3 className="mb-2 mt-6 text-[17px] font-semibold leading-7 tracking-[-0.01em] first:mt-0">{children}</h3>,
  h2: ({ children }) => <h3 className="mb-2 mt-6 text-[17px] font-semibold leading-7 tracking-[-0.01em] first:mt-0">{children}</h3>,
  h3: ({ children }) => <h4 className="mb-1.5 mt-5 text-[15px] font-semibold leading-7 first:mt-0">{children}</h4>,
  h4: ({ children }) => <h4 className="mb-1.5 mt-5 text-[15px] font-semibold leading-7 first:mt-0">{children}</h4>,
  ul: ({ children }) => <ul className="my-3 list-disc pl-5 marker:text-slate-400 first:mt-0 last:mb-0 [&_ol]:my-1 [&_ul]:my-1">{children}</ul>,
  ol: ({ children, start }) => (
    <ol className="my-3 list-decimal pl-5 marker:text-sm marker:font-medium marker:text-text-secondary first:mt-0 last:mb-0 [&_ol]:my-1 [&_ul]:my-1" start={start}>{children}</ol>
  ),
  li: ({ children }) => <li className="my-1 pl-1 [&>p]:my-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-4 border-l-2 border-slate-300 pl-4 text-text-secondary first:mt-0 last:mb-0 [&>p]:my-2">{children}</blockquote>
  ),
  hr: () => <hr className="my-5 border-border" />,
  code: ({ children }) => (
    <code className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[0.85em] text-slate-800 [overflow-wrap:anywhere]">{children}</code>
  ),
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  table: ({ children }) => <Table>{children}</Table>,
  thead: ({ children }) => <thead className="bg-slate-50">{children}</thead>,
  tr: ({ children }) => <tr className="border-b border-border last:border-b-0">{children}</tr>,
  th: ({ children, style }) => (
    <th className={cn('whitespace-nowrap px-3 py-2 text-xs font-semibold text-text-secondary', align(style))}>{children}</th>
  ),
  td: ({ children, style }) => <td className={cn('px-3 py-2 align-top tabular-nums', align(style))}>{children}</td>,
  a: ({ children, href }) => (href ? (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={`Opens ${hostOf(href)}`}
      className="font-medium text-primary underline decoration-primary/30 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-primary focus:outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-primary/40">
      {children}
    </a>
  ) : <span>{children}</span>),
  input: ({ checked }) => (
    <input type="checkbox" checked={Boolean(checked)} readOnly disabled className="mr-1.5 h-3.5 w-3.5 translate-y-[1px] accent-primary" />
  ),
};

const Block = memo(function Block({ text }: { text: string }) {
  if (!text) return null;
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} allowedElements={ALLOWED} unwrapDisallowed
      urlTransform={safeUrl} components={components}>
      {text}
    </ReactMarkdown>
  );
});

export default function MarkdownText({ text, streaming = false, className }: {
  text: string; streaming?: boolean; className?: string;
}) {
  const shown = useSmoothText(text, streaming);
  const blocks = useMemo(() => splitBlocks(shown), [shown]);
  const last = blocks.length - 1;
  return (
    <div className={cn('min-w-0 break-words text-[15px] leading-7 text-text-primary', streaming && 'assistant-streaming', className)}
      aria-busy={streaming || undefined}>
      {blocks.map((block, index) => (
        // Blocks only ever grow at the end, so the index is a stable key.
        <Block key={index} text={streaming && index === last ? repairTail(block) : block} />
      ))}
    </div>
  );
}

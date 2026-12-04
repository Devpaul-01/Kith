// Assistant text is model- and user-influenced: no HTML, no images, and only
// http(s) links.
import { memo, useEffect, useRef, useState } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const ALLOWED = [
  'p', 'strong', 'em', 'ul', 'ol', 'li', 'code', 'pre', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'a', 'h1', 'h2', 'h3', 'h4', 'hr', 'br', 'del',
];

export function safeUrl(url: string): string {
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : '';
  } catch {
    return '';
  }
}

const heading: Components['h1'] = ({ children }) => (
  <h3 className="mt-4 mb-2 text-base font-semibold">{children}</h3>
);

const components: Components = {
  p: ({ children }) => <p className="my-3 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-3 list-disc pl-5">{children}</ul>,
  ol: ({ children, start }) => <ol className="my-3 list-decimal pl-5" start={start}>{children}</ol>,
  blockquote: ({ children }) => <blockquote className="my-3 border-l-2 border-border pl-3 text-text-secondary">{children}</blockquote>,
  code: ({ children }) => <code className="rounded bg-slate-100 px-1 font-mono text-[13px]">{children}</code>,
  pre: ({ children }) => (
    <pre className="my-3 overflow-x-auto rounded-xl border border-border bg-slate-50 p-3 font-mono text-[13px] leading-6 [&>code]:bg-transparent [&>code]:p-0">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-3 overflow-x-auto" tabIndex={0} role="region" aria-label="Table">
      <table className="w-full border-collapse text-sm">{children}</table>
    </div>
  ),
  tr: ({ children }) => <tr className="border-b border-border">{children}</tr>,
  th: ({ children }) => <th className="px-2 py-1.5 text-left font-semibold">{children}</th>,
  td: ({ children }) => <td className="px-2 py-1.5 align-top tabular-nums">{children}</td>,
  a: ({ children, href }) => (href ? (
    <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={`Opens ${new URL(href).hostname}`}
      className="text-primary underline underline-offset-2">
      {children}
    </a>
  ) : <span>{children}</span>),
  h1: heading, h2: heading, h3: heading, h4: heading,
};

const Rendered = memo(function Rendered({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} allowedElements={ALLOWED} unwrapDisallowed
      urlTransform={safeUrl} components={components}>
      {text}
    </ReactMarkdown>
  );
});

/** The latest value, updated at most once per `ms`. */
function useThrottled(value: string, ms: number, active: boolean): string {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (!active) return;
    const wait = Math.max(0, ms - (Date.now() - last.current));
    const timer = setTimeout(() => { last.current = Date.now(); setShown(value); }, wait);
    return () => clearTimeout(timer);
  }, [value, ms, active]);
  return active ? shown : value;
}

export default function MarkdownText({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const current = useThrottled(text, 50, streaming);
  // While streaming, the unfinished last line stays plain so half-written syntax does not jump about.
  const cut = streaming ? current.lastIndexOf('\n') + 1 : current.length;
  return (
    <div className="break-words text-[15px] leading-7 text-text-primary">
      {cut > 0 && <Rendered text={current.slice(0, cut)} />}
      {cut < current.length && <p className="whitespace-pre-wrap">{current.slice(cut)}</p>}
    </div>
  );
}

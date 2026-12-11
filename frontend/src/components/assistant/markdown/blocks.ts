// Pure helpers for showing Markdown while it is still arriving.
//
// A streamed reply is split into top-level blocks so finished blocks can be
// memoised and only the newest one re-renders as text arrives. The newest
// block is "repaired" so half-written syntax (an open fence, a lone list
// marker, an unfinished link) never flashes on screen as broken output.

const FENCE = /^\s{0,3}(```|~~~)/;
const LIST_ITEM = /^\s{0,3}([-*+]|\d{1,9}[.)])\s/;
const TABLE_ROW = /^\s*\|/;
const INDENTED = /^(\s{2,}|\t)\S/;

/**
 * Top-level blocks separated by blank lines. Code fences are kept whole, and
 * list items and table rows separated by blank lines stay in one block so a
 * list keeps its numbering and spacing.
 */
export function splitBlocks(text: string): string[] {
  const lines = text.split('\n');
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence = false;
  let pendingBlank = false;

  const flush = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
  };

  for (const line of lines) {
    if (FENCE.test(line)) {
      if (!inFence && pendingBlank) { flush(); pendingBlank = false; }
      inFence = !inFence;
      current.push(line);
      continue;
    }
    if (inFence) { current.push(line); continue; }
    if (line.trim() === '') {
      if (current.length) pendingBlank = true;
      continue;
    }
    if (pendingBlank) {
      const first = current[0] ?? '';
      const continues = INDENTED.test(line)
        || (LIST_ITEM.test(line) && LIST_ITEM.test(first))
        || (TABLE_ROW.test(line) && TABLE_ROW.test(first));
      if (continues) current.push('');
      else flush();
      pendingBlank = false;
    }
    current.push(line);
  }
  flush();
  return blocks;
}

const countOf = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

/**
 * Makes the unfinished end of a streamed block safe to render: closes an open
 * code fence, inline code and emphasis, shows an unfinished link as its text,
 * and drops a trailing line that is only the start of some syntax.
 */
export function repairTail(block: string): string {
  let text = block;
  const fences = text.split('\n').filter((line) => FENCE.test(line)).length;
  if (fences % 2 === 1) return `${text.replace(/\n\s*`{0,2}$/, '')}\n\`\`\``;

  const lines = text.split('\n');
  const last = lines[lines.length - 1];
  // "-", "1.", "#", "|", "--", "==" alone would render as an empty bullet,
  // heading, rule, or turn the line above into a heading.
  if (/^\s*([-*+]|\d{1,9}[.)]?|#{1,6}|>|\|[^|]*|[-=_*]{1,3}|`{1,2})\s*$/.test(last)) {
    lines.pop();
    text = lines.join('\n');
  }
  // A table is shown once its header and separator rows have both arrived.
  if (TABLE_ROW.test(lines[0] ?? '') && !lines.some((line) => /^\s*\|?\s*:?-{3,}/.test(line))) return '';

  // An unfinished link shows as its text until the address is complete.
  text = text.replace(/\[([^\]\n]*)\]\([^)\s]*$/, '$1').replace(/\[([^\]\n]*)$/, '$1');

  if (countOf(text, /`/g) % 2 === 1) text += '`';
  const withoutCode = text.replace(/`[^`]*`/g, '');
  if (countOf(withoutCode, /\*\*/g) % 2 === 1) {
    // Bold that has opened: close it, or drop the marker if nothing follows it yet.
    text = /\*\*\s*$/.test(text) ? text.replace(/\*\*\s*$/, '') : `${text.replace(/\s+$/, '')}**`;
  }
  return text.replace(/\s+$/, '');
}

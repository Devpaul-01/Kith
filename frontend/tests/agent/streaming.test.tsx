import { StrictMode } from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import MarkdownText from '@/components/assistant/MarkdownText';
import { repairTail, splitBlocks } from '@/components/assistant/markdown/blocks';
import { useSmoothText } from '@/hooks/useSmoothText';

describe('splitBlocks', () => {
  it('splits on blank lines but keeps fences, lists and tables whole', () => {
    const text = [
      '## Heading', '', 'A paragraph.', '',
      '```js', 'const a = 1;', '', 'const b = 2;', '```', '',
      '1. one', '', '2. two', '   continued', '',
      '| a | b |', '| - | - |', '| 1 | 2 |',
    ].join('\n');
    expect(splitBlocks(text)).toEqual([
      '## Heading',
      'A paragraph.',
      '```js\nconst a = 1;\n\nconst b = 2;\n```',
      '1. one\n\n2. two\n   continued',
      '| a | b |\n| - | - |\n| 1 | 2 |',
    ]);
  });

  it('keeps an unfinished fence as one block', () => {
    expect(splitBlocks('Intro\n\n```\nline one\n\nline two')).toEqual(['Intro', '```\nline one\n\nline two']);
  });
});

describe('repairTail', () => {
  it.each([
    ['closes an open code fence', '```ts\nconst a = 1', '```ts\nconst a = 1\n```'],
    ['drops a bare list marker', '1. First\n2.', '1. First'],
    ['drops a bare bullet', '- First\n-', '- First'],
    ['drops a bare heading marker', '##', ''],
    ['closes inline code', 'Use `npm run', 'Use `npm run`'],
    ['closes bold', 'This is **important', 'This is **important**'],
    ['shows link text before the url arrives', 'See [the docs](https://exa', 'See the docs'],
  ])('%s', (_name, input, output) => {
    expect(repairTail(input)).toBe(output);
  });

  it('holds a table back until its separator row arrives', () => {
    expect(repairTail('| Name | Amount |')).toBe('');
    expect(repairTail('| Name | Amount |\n| --- | ---: |')).toContain('| Name | Amount |');
  });
});

describe('MarkdownText', () => {
  it('never shows raw markdown syntax mid-stream', () => {
    // A fresh render shows its text at once, so each snapshot is checked whole.
    const first = render(<MarkdownText text={'Plan:\n\n1. Book the hall\n2.'} streaming />);
    expect(first.container.querySelectorAll('li')).toHaveLength(1);
    expect(first.container.textContent).not.toMatch(/2\.\s*$/);
    first.unmount();
    const { container } = render(<MarkdownText text={'Plan:\n\n1. Book the hall\n2. Send **invi'} streaming />);
    expect(container.textContent).not.toContain('**');
    expect(screen.getByText('invi').tagName).toBe('STRONG');
  });

  it('marks the reply busy only while streaming', () => {
    const { container, rerender } = render(<MarkdownText text="Hello" streaming />);
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true');
    rerender(<MarkdownText text="Hello" />);
    expect(container.firstElementChild).not.toHaveAttribute('aria-busy', 'true');
  });

  it('keeps wide tables in a sideways scroll frame and honours alignment', () => {
    render(<MarkdownText text={'| Item | Amount |\n| --- | ---: |\n| Chairs | 12,000 |'} />);
    expect(screen.getByRole('table').parentElement).toHaveClass('overflow-x-auto');
    expect(screen.getByText('12,000')).toHaveClass('text-right');
  });
});

describe('useSmoothText', () => {
  afterEach(() => vi.useRealTimers());

  it('reveals streamed text over a few frames and catches up', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const { result, rerender } = renderHook(({ text, streaming }) => useSmoothText(text, streaming),
      { initialProps: { text: '', streaming: true } });
    rerender({ text: 'x'.repeat(80), streaming: true });
    act(() => { vi.advanceTimersByTime(16); });
    expect(result.current.length).toBeGreaterThan(0);
    expect(result.current.length).toBeLessThan(80);
    act(() => { vi.advanceTimersByTime(16 * 40); });
    expect(result.current).toHaveLength(80);
  });

  it('keeps revealing under StrictMode double-mounting', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const { result, rerender } = renderHook(({ text }) => useSmoothText(text, true),
      { initialProps: { text: 'Line 1.' }, wrapper: StrictMode });
    rerender({ text: 'Line 1.\n\nLine 2.' });
    act(() => { vi.advanceTimersByTime(16 * 40); });
    expect(result.current).toBe('Line 1.\n\nLine 2.');
  });

  it('shows saved text at once', () => {
    const { result } = renderHook(() => useSmoothText('Saved reply', false));
    expect(result.current).toBe('Saved reply');
  });
});

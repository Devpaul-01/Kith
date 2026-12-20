import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyConversation } from '@/components/assistant/EmptyConversation';
import { ADMIN_STARTER_PROMPTS, EMPTY_COPY, STARTER_PROMPTS } from '@/constants/agent';
import { useWorkspaceStore } from '@/store/workspaceStore';

const asRole = (role: 'admin' | 'member') => act(() => { useWorkspaceStore.setState({ member: { role } } as never); });

beforeEach(() => asRole('member'));
afterEach(() => cleanup());

describe('EmptyConversation', () => {
  it('shows role-aware copy that says what the assistant can do and that approval comes first', () => {
    const { rerender } = render(<EmptyConversation workspaceName="Ade Family" disabled={false} onPick={() => {}} />);
    expect(screen.getByText(EMPTY_COPY.member)).toBeTruthy();
    expect(EMPTY_COPY.member).toMatch(/approve/i);

    asRole('admin');
    rerender(<EmptyConversation workspaceName="Ade Family" disabled={false} onPick={() => {}} />);
    expect(screen.getByText(EMPTY_COPY.admin)).toBeTruthy();
    expect(EMPTY_COPY.admin).toMatch(/approve/i);
  });

  it('offers members read and write starters but nothing admin-only', () => {
    render(<EmptyConversation disabled={false} onPick={() => {}} />);
    const shown = screen.getAllByRole('button').map((button) => button.textContent);
    expect(shown).toEqual(STARTER_PROMPTS.map((prompt) => prompt.label));
    expect(shown).not.toContain(ADMIN_STARTER_PROMPTS[0].label);
    expect(STARTER_PROMPTS.some((prompt) => prompt.mode === 'draft')).toBe(true);
    expect(STARTER_PROMPTS.some((prompt) => prompt.mode === 'send')).toBe(true);
  });

  it('adds the admin starters for admins', () => {
    asRole('admin');
    render(<EmptyConversation disabled={false} onPick={() => {}} />);
    expect(screen.getAllByRole('button').map((button) => button.textContent))
      .toEqual([...STARTER_PROMPTS, ...ADMIN_STARTER_PROMPTS].map((prompt) => prompt.label));
  });

  it('no longer suggests prompts the tools cannot answer well', () => {
    asRole('admin');
    render(<EmptyConversation disabled={false} onPick={() => {}} />);
    const text = screen.getByTestId('assistant-empty').textContent ?? '';
    for (const retired of ["What's overdue for me this week?", 'Summarize my contributions this month', 'Show my open tasks']) {
      expect(text).not.toContain(retired);
    }
  });

  it('passes the tapped starter to the page, and does nothing while a turn is running', async () => {
    const onPick = vi.fn();
    const { rerender } = render(<EmptyConversation disabled={false} onPick={onPick} />);
    await userEvent.click(screen.getByRole('button', { name: STARTER_PROMPTS[0].label }));
    expect(onPick).toHaveBeenCalledWith(STARTER_PROMPTS[0]);

    onPick.mockClear();
    rerender(<EmptyConversation disabled onPick={onPick} />);
    await userEvent.click(screen.getByRole('button', { name: STARTER_PROMPTS[0].label }));
    expect(onPick).not.toHaveBeenCalled();
  });

  it('keeps every draft starter an unfinished sentence, so it cannot be sent by mistake as a complete request', () => {
    for (const prompt of [...STARTER_PROMPTS, ...ADMIN_STARTER_PROMPTS].filter((p) => p.mode === 'draft')) {
      expect(prompt.text.endsWith(' ')).toBe(true);
    }
  });
});

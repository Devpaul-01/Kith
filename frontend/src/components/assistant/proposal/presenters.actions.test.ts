import { describe, expect, it } from 'vitest';
import { presentProposal, PROPOSAL_TOOLS } from './presenters';
import type { Proposal } from '@/types/agent';

const card = (tool: string, view: Record<string, unknown>, after: Record<string, unknown>) =>
  ({ id: 'p', tool, tier: 3, summary: '', parameters: {}, before: { view }, after, expires_at: '' }) as unknown as Proposal;

const rows = (proposal: Proposal) => presentProposal(proposal).rows.map((row) =>
  [row.label, row.after.kind === 'text' ? row.after.text : row.after.amount]);

describe('reviewed action cards', () => {
  it('shows only the task fields that change', () => {
    const view = { title: 'Book venue', container_name: 'Wedding', due_date: null, description: 'x' };
    expect(rows(card('update_task_details', view, { ...view, title: 'Book hall' }))).toEqual([['Title', 'Book hall']]);
  });

  it('shows the exact announcement and how many get it', () => {
    expect(rows(card('announce_to_workspace', {}, { recipient_count: 4, title: 'Meet', body: 'At 4pm', audience: 'all' })))
      .toEqual([['Recipients', '4'], ['Title', 'Meet'], ['Message', 'At 4pm'], ['Sent to', 'Everyone']]);
  });

  it('warns that a new public link replaces the old one', () => {
    const labels = rows(card('create_public_link', { name: 'Gala', has_link: true, show_names: true }, {})).map(([label]) => label);
    expect(labels).toContain('Old link');
  });

  it('names who is reminded and what they owe', () => {
    const view = { container_name: 'Dues', recipients: [{ name: 'Ada', amount: 20, currency: 'USD' }], recently_reminded: 0, not_reachable: 0 };
    expect(rows(card('remind_members', view, {}))).toEqual([['Reminding', '1'], ['Who', 'Ada (20 USD)']]);
  });

  it('has a title for every reviewed action', () => {
    for (const tool of ['add_participants_from_group', 'announce_to_workspace', 'convert_to_recurring', 'create_milestone', 'create_public_link', 'remind_members', 'remove_group_member', 'restore_container', 'update_milestone', 'update_task_details']) {
      expect(PROPOSAL_TOOLS[tool]).toBeDefined();
    }
  });
});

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

  it('warns that a new public link replaces the old one', () => {
    const labels = rows(card('create_public_link', { name: 'Gala', has_link: true, show_names: true }, {})).map(([label]) => label);
    expect(labels).toContain('Old link');
  });

  it('has a title for every reviewed action', () => {
    for (const tool of ['add_participants_from_group', 'create_milestone', 'create_public_link', 'remove_group_member', 'restore_container', 'update_milestone', 'update_task_details']) {
      expect(PROPOSAL_TOOLS[tool]).toBeDefined();
    }
  });
});

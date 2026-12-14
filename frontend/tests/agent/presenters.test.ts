import { describe, expect, it } from 'vitest';
import {
  PROPOSAL_TOOLS, confirmVerb, invalidationKeys, outcomeLine, presentProposal, type CardRow, type CardValue,
} from '@/components/assistant/proposal/presenters';
import { proposalSchema, type Proposal } from '@/types/agent';
import cards from '../fixtures/agent/proposal-cards.json';

// Cards captured from the real backend validators and proposal builders, one
// per tool plus the variants that change what a card says.
const proposals = cards.map((card) => proposalSchema.parse({ ...card, parameters: {}, expires_at: '2099-01-01T00:00:00.000Z' }));
const find = (tool: string, where: (p: Proposal) => boolean = () => true) => {
  const found = proposals.find((p) => p.tool === tool && where(p));
  if (!found) throw new Error(`no ${tool} fixture`);
  return found;
};

const textOf = (value: CardValue) => (value.kind === 'text' ? value.text : `${value.amount} ${value.currency}`);
const rowText = (row: CardRow) => [row.label, row.before && textOf(row.before), textOf(row.after)].filter(Boolean).join(' | ');
const rowFor = (tool: string, label: string, where?: (p: Proposal) => boolean) =>
  presentProposal(find(tool, where)).rows.find((row) => row.label === label);

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const CODE_WORD = /\b[a-z]+_[a-z_]+\b/;

describe('proposal presenters on real cards', () => {
  it('covers every backend tool', () => {
    expect(Object.keys(PROPOSAL_TOOLS)).toHaveLength(41);
    expect(new Set(proposals.map((p) => p.tool))).toEqual(new Set(Object.keys(PROPOSAL_TOOLS)));
  });

  it.each(proposals.map((p) => [`${p.tool} (tier ${p.tier})`, p] as const))('%s reads as plain labelled rows', (_name, card) => {
    const view = presentProposal(card);
    expect(view.rows.length).toBeGreaterThan(0);
    const labels = view.rows.map((row) => row.label);
    expect(new Set(labels).size).toBe(labels.length);
    const shown = [view.caption ?? '', ...view.rows.map(rowText)].join('\n');
    expect(shown).not.toMatch(UUID);
    expect(shown).not.toMatch(CODE_WORD);
    expect(shown).not.toMatch(/undefined|null|NaN|\[object/);
    expect(shown).not.toContain('on_approval');
    expect(PROPOSAL_TOOLS[card.tool].title).toBeTruthy();
    expect(outcomeLine(card)).toBeTruthy();
  });

  it('asks for a typed confirmation in words that match the action', () => {
    for (const card of proposals.filter((p) => p.tier === 4)) {
      expect(card.secondary_confirmation?.method).toBe('typed');
      expect(confirmVerb(card.tool), card.tool).not.toBe('carry out this action');
    }
  });

  it('shows the changed fields of an update, old beside new', () => {
    const name = rowFor('update_container', 'Name');
    expect(name?.before).toBeDefined();
    expect(name && textOf(name.after)).toBe('Big wedding');
    expect(presentProposal(find('update_participant')).rows.every((row) => row.before && textOf(row.before) !== textOf(row.after)))
      .toBe(true);
  });

  it('names people instead of showing member ids', () => {
    const tasks = presentProposal(find('bulk_create_tasks')).rows.map(rowText).join('\n');
    expect(tasks).toContain('Buy groceries');
    const batch = find('add_participants_batch');
    const first = (batch.before.members as { display_name: string }[])[0].display_name;
    expect(presentProposal(batch).rows.map((row) => row.label)).toContain(first);
  });

  it('describes each cycle override by what it does', () => {
    const kinds = proposals.filter((p) => p.tool === 'override_cycle').map((p) => p.after.override_type);
    expect(new Set(kinds).size).toBeGreaterThan(1);
    for (const card of proposals.filter((p) => p.tool === 'override_cycle')) {
      const view = presentProposal(card);
      expect(view.rows.map((row) => row.label)).toEqual(expect.arrayContaining(['Cycle', 'Override', 'Effect', 'Reason']));
      expect(outcomeLine(card)).not.toBe(PROPOSAL_TOOLS.override_cycle.outcome);
    }
    const adjust = find('override_cycle', (p) => p.after.override_type === 'adjust_target');
    const target = presentProposal(adjust).rows.find((row) => row.label === 'Target');
    expect(target?.before && textOf(target.before)).toBe('5000 NGN');
    expect(target && textOf(target.after)).toBe('7500.5 NGN');
  });

  it('shows the target change for set_target', () => {
    const target = rowFor('set_target', 'Target');
    expect(target?.before).toEqual({ kind: 'money', amount: 5000, currency: 'NGN' });
    expect(target?.after).toEqual({ kind: 'money', amount: 7500.5, currency: 'NGN' });
  });

  it('says what stays and what goes for destructive actions', () => {
    expect(rowFor('delete_container', 'Removal')?.after).toEqual({ kind: 'text', text: 'Hidden from normal views. An admin can restore it.' });
    expect(rowFor('remove_participant', 'Also deleted')?.after).toEqual(
      { kind: 'text', text: '4 targets, 1 carry-forward. This cannot be undone.' },
    );
    expect(rowFor('delete_member', 'Workspace access')?.after).toEqual({ kind: 'text', text: 'Removed' });
    expect(rowFor('delete_task', 'Attachments')?.after).toEqual({ kind: 'text', text: '3 files stay in storage' });
  });

  it('refreshes members and money screens as well as the workspace', () => {
    expect(invalidationKeys('delete_member', 'w1')).toContainEqual(['members', 'w1']);
    expect(invalidationKeys('record_contribution_for_member', 'w1')).toContainEqual(['contribution', 'w1']);
    expect(invalidationKeys('delete_task', 'w1')).toContainEqual(['workspaces', 'w1']);
  });
});

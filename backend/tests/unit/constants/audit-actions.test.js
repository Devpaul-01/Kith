// tests/unit/constants/audit-actions.test.js
//
// ACT-09 / OBS-3: the Action filter used to be a hand-kept list in the page that fell
// 14 actions behind the backend. These contract tests make drift a CI failure instead.
const {
  AUDIT_ACTIONS, AUDIT_ACTION_DESCRIPTIONS, AUDIT_ACTION_LABELS, MEMBER_VISIBLE_ACTIONS,
  listAuditActions, describeAuditAction, describeAuditDetails,
} = require('../../../src/constants/audit-actions');

const ALL = Object.values(AUDIT_ACTIONS);

describe('constants/audit-actions', () => {
  it('has no duplicate action strings', () => {
    expect(new Set(ALL).size).toBe(ALL.length);
  });

  it('every action has a description and a label (and no orphans exist)', () => {
    expect(Object.keys(AUDIT_ACTION_DESCRIPTIONS).sort()).toEqual([...ALL].sort());
    expect(Object.keys(AUDIT_ACTION_LABELS).sort()).toEqual([...ALL].sort());
  });

  it('listAuditActions returns every action exactly once, with its label', () => {
    const list = listAuditActions();
    expect(list.map((a) => a.value).sort()).toEqual([...ALL].sort());
    for (const { value, label } of list) expect(label).toBe(AUDIT_ACTION_LABELS[value]);
  });

  it('includes the privilege-change actions (ACT-05)', () => {
    expect(ALL).toEqual(expect.arrayContaining(['member.role_changed', 'member.deactivated', 'member.reactivated']));
  });

  it('keeps the privilege-change actions admin-only on the dashboard feed', () => {
    for (const a of ['member.role_changed', 'member.deactivated', 'member.reactivated']) {
      expect(MEMBER_VISIBLE_ACTIONS).not.toContain(a);
    }
  });

  it('describeAuditAction does not leak the new snapshot metadata into the dashboard sentence', () => {
    expect(describeAuditAction('member.role_changed', { member_name: 'Pat', previous_role: 'member', new_role: 'admin' }))
      .toBe("changed a member's role");
  });

  describe('describeAuditDetails shows the subject snapshots with readable labels (ACT-06)', () => {
    it('labels container, member, group, contributor, amount and role snapshots, in reading order', () => {
      // Keys arrive in jsonb order (shortest first), not in the order they were written.
      expect(describeAuditDetails({
        amount: '5000 NGN', new_role: 'admin', previous_role: 'member', group_name: 'Elders',
        member_name: 'Chidi', container_name: 'Aunt Ada 60th Fund', contributor_name: 'Ngozi',
        source_container_name: 'Reunion', reason: 'kept last',
      })).toEqual([
        { label: 'Converted from', value: 'Reunion' },
        { label: 'Container', value: 'Aunt Ada 60th Fund' },
        { label: 'Group', value: 'Elders' },
        { label: 'Member', value: 'Chidi' },
        { label: 'Contributor', value: 'Ngozi' },
        { label: 'Amount', value: '5000 NGN' },
        { label: 'Previous role', value: 'member' },
        { label: 'New role', value: 'admin' },
        { label: 'Reason', value: 'kept last' },
      ]);
    });

    it('skips a snapshot that could not be looked up (null) instead of printing "null"', () => {
      expect(describeAuditDetails({ container_name: null, member_name: 'Chidi' }))
        .toEqual([{ label: 'Member', value: 'Chidi' }]);
    });

    it('still hides ids', () => {
      expect(describeAuditDetails({ workspace_member_id: '8b2f6c1e-1111-4a2b-9c3d-0123456789ab', member_name: 'Chidi' }))
        .toEqual([{ label: 'Member', value: 'Chidi' }]);
    });
  });

  it('spells out the reason code written by the milestone cleanup migration', () => {
    expect(describeAuditDetails({ reason: 'legacy_completion_duplicate' }))
      .toEqual([{ label: 'Reason', value: 'Automatic cleanup of a duplicate completion milestone' }]);
  });
});


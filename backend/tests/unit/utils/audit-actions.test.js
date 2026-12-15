// tests/unit/utils/audit-actions.test.js
//
// Placed under tests/unit/utils per the existing test file layout in
// this project (audit-actions.js lives in src/constants/, but there is
// no tests/unit/constants directory convention established elsewhere —
// grouping with the other small pure-logic unit tests keeps discovery
// simple; testMatch picks up any tests/unit/**/*.test.js regardless of
// subfolder name).

const {
  AUDIT_ACTIONS,
  AUDIT_ACTION_DESCRIPTIONS,
  MEMBER_VISIBLE_ACTIONS,
  describeAuditAction,
  describeAuditDetails,
} = require('../../../src/constants/audit-actions');

describe('constants/audit-actions', () => {
  it('has a description entry for every action in AUDIT_ACTIONS (exhaustive cross-reference)', () => {
    // Fails CI immediately if a new action is added to the enum without
    // a matching human-readable description, rather than relying on a
    // human to remember to update both maps in lockstep.
    Object.values(AUDIT_ACTIONS).forEach((action) => {
      expect(AUDIT_ACTION_DESCRIPTIONS[action]).toBeDefined();
      expect(typeof AUDIT_ACTION_DESCRIPTIONS[action]).toBe('string');
    });
  });

  describe('describeAuditAction', () => {
    it('prioritizes metadata.fields over the static description map, even for a known action', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.CONTAINER_SETTINGS_CHANGED, {
        fields: ['name', 'budget_target'],
      });
      expect(result).toBe('changed name, budget_target');
    });

    it('uses metadata.keys when fields is absent', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED, {
        keys: ['reminder_templates', 'invite_message'],
      });
      expect(result).toBe('updated reminder_templates, invite_message');
    });

    it('fields takes precedence over keys when both are present (if/else-if ordering)', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED, {
        fields: ['a'],
        keys: ['b'],
      });
      expect(result).toBe('changed a');
    });

    it('uses singular "participant" when added_count is exactly 1', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, {
        added_count: 1,
      });
      expect(result).toBe('added 1 participant');
    });

    it('uses plural "participants" when added_count is 0 (grammatically correct, easy off-by-one)', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, {
        added_count: 0,
      });
      expect(result).toBe('added 0 participants');
    });

    it('uses plural "participants" when added_count is greater than 1', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.CONTAINER_PARTICIPANTS_ADDED, {
        added_count: 5,
      });
      expect(result).toBe('added 5 participants');
    });

    it('falls through to the static description map for a known action with no special metadata', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.DISPUTE_RAISED, null);
      expect(result).toBe('raised a dispute');
    });

    it('falls through to the static map when metadata is an empty object', () => {
      const result = describeAuditAction(AUDIT_ACTIONS.MEMBER_ACCEPTED, {});
      expect(result).toBe('joined the workspace');
    });

    it('falls back to a dot-to-space replacement for an unknown action string', () => {
      const result = describeAuditAction('foo.bar.baz', null);
      expect(result).toBe('foo bar baz');
    });

    it('handles undefined metadata without throwing (optional chaining)', () => {
      expect(() => describeAuditAction(AUDIT_ACTIONS.TASK_CREATED, undefined)).not.toThrow();
      expect(describeAuditAction(AUDIT_ACTIONS.TASK_CREATED, undefined)).toBe('created a task');
    });
  });

  describe('describeAuditDetails', () => {
    it('returns [] for missing, null or non-object metadata', () => {
      expect(describeAuditDetails(null)).toEqual([]);
      expect(describeAuditDetails(undefined)).toEqual([]);
      expect(describeAuditDetails('x')).toEqual([]);
      expect(describeAuditDetails(['a'])).toEqual([]);
    });

    it('drops id-shaped keys so raw ids are never shown', () => {
      const details = describeAuditDetails({
        correction_entry_id: 'c0a8e1f2-1111-4222-8333-444455556666',
        source_container_id: 'abc',
        workspace_member_id: 'abc',
        member_ids: ['abc'],
        id: 'abc',
        previous_amount: 5000,
        corrected_amount: 7000,
      });
      expect(details).toEqual([
        { label: 'Previous amount', value: '5000' },
        { label: 'Corrected amount', value: '7000' },
      ]);
    });

    it('drops UUID-shaped values even under an unrecognised key', () => {
      const details = describeAuditDetails({
        something: '0b9d6f5e-3c1a-4a9e-8f0e-1a2b3c4d5e6f',
        note: 'kept',
      });
      expect(details).toEqual([{ label: 'Note', value: 'kept' }]);
    });

    it('formats booleans, arrays and humanises unknown keys; skips nested objects and empty values', () => {
      const details = describeAuditDetails({
        is_proxy: true,
        fields: ['name', 'currency'],
        some_new_key: 'v',
        nested: { a: 1 },
        reason: null,
        empty: '',
      });
      expect(details).toEqual([
        { label: 'Proxy member', value: 'Yes' },
        { label: 'Changed', value: 'name, currency' },
        { label: 'Some new key', value: 'v' },
      ]);
    });
  });

  describe('MEMBER_VISIBLE_ACTIONS', () => {
    it('only contains real audit actions', () => {
      const all = Object.values(AUDIT_ACTIONS);
      for (const a of MEMBER_VISIBLE_ACTIONS) expect(all).toContain(a);
    });

    it('does not expose sensitive actions to members', () => {
      const hidden = [
        AUDIT_ACTIONS.LEDGER_SUBMITTED, AUDIT_ACTIONS.LEDGER_CORRECTED,
        AUDIT_ACTIONS.LEDGER_REJECTED,  AUDIT_ACTIONS.LEDGER_DELETED,
        AUDIT_ACTIONS.DISPUTE_RAISED,   AUDIT_ACTIONS.DISPUTE_RESOLVED,
        AUDIT_ACTIONS.MEMBER_REMOVED,   AUDIT_ACTIONS.MEMBER_INVITED,
        AUDIT_ACTIONS.WORKSPACE_SETTINGS_CHANGED, AUDIT_ACTIONS.WORKSPACE_DELETED,
      ];
      for (const a of hidden) expect(MEMBER_VISIBLE_ACTIONS).not.toContain(a);
    });
  });
});

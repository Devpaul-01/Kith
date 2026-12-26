// tests/unit/validators/workspace.validator.test.js
const {
  createWorkspaceSchema,
  updateWorkspaceSchema,
  updateSettingsSchema,
  announceSchema,
  createMemberSchema,
  updateMemberSchema,
  createGroupSchema,
  updateGroupSchema,
  addGroupMembersSchema,
  createContainerSchema,
  updateContainerSchema,
  completeContainerSchema,
  convertToRecurringSchema,
  FAMILY_TYPES,
  RECURRENCE_CADENCES,
} = require('../../../src/validators/workspace.validator');
const { ZodError } = require('zod');

const uuid = '11111111-1111-4111-8111-111111111111';

describe('validators/workspace.validator', () => {
  describe('shared constants', () => {
    it('FAMILY_TYPES and RECURRENCE_CADENCES are non-empty arrays used consistently by their schemas', () => {
      expect(FAMILY_TYPES.length).toBeGreaterThan(0);
      expect(RECURRENCE_CADENCES.length).toBeGreaterThan(0);

      FAMILY_TYPES.forEach((ft) => {
        expect(() => createWorkspaceSchema.parse({ name: 'X Family', base_currency: 'USD', family_type: ft })).not.toThrow();
      });
    });
  });

  describe('createWorkspaceSchema', () => {
    it('accepts a minimal valid payload and defaults family_type to "extended"', () => {
      const result = createWorkspaceSchema.parse({ name: 'The Smiths', base_currency: 'USD' });
      expect(result.family_type).toBe('extended');
    });

    it('rejects an unsupported base_currency', () => {
      expect(() => createWorkspaceSchema.parse({ name: 'X', base_currency: 'XXX' })).toThrow(ZodError);
    });

    it('rejects a name shorter than 2 characters', () => {
      expect(() => createWorkspaceSchema.parse({ name: 'X', base_currency: 'USD' })).toThrow(ZodError);
    });
  });

  describe('updateWorkspaceSchema', () => {
    it('accepts an empty object', () => {
      expect(() => updateWorkspaceSchema.parse({})).not.toThrow();
    });

    it('accepts null for nullable fields', () => {
      expect(() => updateWorkspaceSchema.parse({ description: null, avatar_url: null })).not.toThrow();
    });

    it('rejects an invalid visibility value', () => {
      expect(() => updateWorkspaceSchema.parse({ visibility: 'secret' })).toThrow(ZodError);
    });
  });

  describe('updateSettingsSchema', () => {
    it('accepts a nested reminder_templates object', () => {
      expect(() =>
        updateSettingsSchema.parse({ reminder_templates: { due_soon: 'Reminder!', overdue: 'Overdue!' } })
      ).not.toThrow();
    });

    it('accepts a nested notification_prefs object with arrays', () => {
      expect(() =>
        updateSettingsSchema.parse({
          notification_prefs: { reminder_days_before: [1, 3, 7], weekly_digest_enabled: true },
        })
      ).not.toThrow();
    });

    it('rejects a negative value inside reminder_days_before', () => {
      expect(() =>
        updateSettingsSchema.parse({ notification_prefs: { reminder_days_before: [-1] } })
      ).toThrow(ZodError);
    });

    it('accepts a completely empty object', () => {
      expect(() => updateSettingsSchema.parse({})).not.toThrow();
    });
  });

  describe('announceSchema', () => {
    it('trims whitespace from title and body', () => {
      const result = announceSchema.parse({ title: '  Hello  ', body: '  World  ' });
      expect(result.title).toBe('Hello');
      expect(result.body).toBe('World');
    });

    it('rejects an empty title', () => {
      expect(() => announceSchema.parse({ title: '', body: 'x' })).toThrow(ZodError);
    });

    it('rejects an empty body', () => {
      expect(() => announceSchema.parse({ title: 'x', body: '' })).toThrow(ZodError);
    });

    it('rejects an invalid target_role', () => {
      expect(() => announceSchema.parse({ title: 'x', body: 'y', target_role: 'owner' })).toThrow(ZodError);
    });
  });

  describe('createMemberSchema', () => {
    it('applies defaults: role="member", relationship_category="other"', () => {
      const result = createMemberSchema.parse({ display_name: 'Aunt Sue' });
      expect(result.role).toBe('member');
      expect(result.relationship_category).toBe('other');
    });

    it('rejects display_name shorter than 2 characters', () => {
      expect(() => createMemberSchema.parse({ display_name: 'X' })).toThrow(ZodError);
    });

    it('rejects an invalid relationship_category', () => {
      expect(() =>
        createMemberSchema.parse({ display_name: 'Aunt Sue', relationship_category: 'stranger' })
      ).toThrow(ZodError);
    });
  });

  describe('updateMemberSchema', () => {
    it('has no defaults anywhere — an empty object round-trips with all keys undefined', () => {
      const result = updateMemberSchema.parse({});
      expect(result.role).toBeUndefined();
      expect(result.is_proxy).toBeUndefined();
    });

    it('accepts a loosely-typed version string with no ISO-date validation', () => {
      // The optimistic-lock `version` field is just a non-empty string;
      // the real comparison against current.updated_at happens in the
      // service layer, not here.
      expect(() => updateMemberSchema.parse({ version: 'not-a-real-date' })).not.toThrow();
    });

    it('rejects a malformed proxy_managed_by UUID', () => {
      expect(() => updateMemberSchema.parse({ proxy_managed_by: 'nope' })).toThrow(ZodError);
    });
  });

  describe.each([
    ['createMemberSchema', (dob) => createMemberSchema.parse({ display_name: 'Aunt Sue', date_of_birth: dob })],
    ['updateMemberSchema', (dob) => updateMemberSchema.parse({ date_of_birth: dob })],
  ])('%s date_of_birth (audit F-04, F-20)', (_name, parse) => {
    it('reads an empty date input as "not known"', () => {
      expect(parse('').date_of_birth).toBeNull();
      expect(parse(null).date_of_birth).toBeNull();
    });

    it('accepts 1900-01-01 and today', () => {
      const today = new Date().toISOString().slice(0, 10);
      expect(parse('1900-01-01').date_of_birth).toBe('1900-01-01');
      expect(parse(today).date_of_birth).toBe(today);
    });

    it.each(['1899-12-31', '2999-12-31', '2001-02-30', 'yesterday'])('rejects %s', (dob) => {
      expect(() => parse(dob)).toThrow(ZodError);
    });
  });

  describe('createGroupSchema / updateGroupSchema / addGroupMembersSchema', () => {
    it('createGroupSchema defaults member_ids to an empty array', () => {
      const result = createGroupSchema.parse({ name: 'Cousins' });
      expect(result.member_ids).toEqual([]);
    });

    it('createGroupSchema rejects a name longer than 80 characters', () => {
      expect(() => createGroupSchema.parse({ name: 'x'.repeat(81) })).toThrow(ZodError);
    });

    it('updateGroupSchema accepts an empty object', () => {
      expect(() => updateGroupSchema.parse({})).not.toThrow();
    });

    it('addGroupMembersSchema rejects an empty member_ids array', () => {
      expect(() => addGroupMembersSchema.parse({ member_ids: [] })).toThrow(ZodError);
    });

    it('addGroupMembersSchema accepts one or more valid UUIDs', () => {
      expect(() => addGroupMembersSchema.parse({ member_ids: [uuid] })).not.toThrow();
    });
  });

  describe('createContainerSchema — superRefine matrix (most complex custom validation in the codebase)', () => {
    const eventBase = { name: 'Birthday Party', container_type: 'event' };
    const recurringBase = { name: 'Monthly Rent', container_type: 'recurring' };

    it('accepts a valid event container with no recurrence fields', () => {
      expect(() => createContainerSchema.parse(eventBase)).not.toThrow();
    });

    it('recurring container missing recurrence_cadence -> issue on that exact path', () => {
      try {
        createContainerSchema.parse({ ...recurringBase, recurrence_start: '2026-01-01' });
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.some((e) => e.path.join('.') === 'recurrence_cadence')).toBe(true);
      }
    });

    it('recurring container missing recurrence_start -> issue on that exact path', () => {
      try {
        createContainerSchema.parse({ ...recurringBase, recurrence_cadence: 'monthly' });
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.some((e) => e.path.join('.') === 'recurrence_start')).toBe(true);
      }
    });

    it('recurring container missing BOTH cadence and start -> BOTH issues present simultaneously', () => {
      try {
        createContainerSchema.parse(recurringBase);
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.length).toBe(2);
        const paths = err.errors.map((e) => e.path.join('.'));
        expect(paths).toContain('recurrence_cadence');
        expect(paths).toContain('recurrence_start');
      }
    });

    it('event container missing cadence/start -> NO issue (rule only applies to recurring)', () => {
      // Inverse case of the recurring checks above — must be tested
      // explicitly, not assumed from the positive case.
      expect(() => createContainerSchema.parse(eventBase)).not.toThrow();
    });

    it('recurring container WITH both cadence and start -> valid', () => {
      expect(() =>
        createContainerSchema.parse({
          ...recurringBase,
          recurrence_cadence: 'monthly',
          recurrence_start: '2026-01-01',
        })
      ).not.toThrow();
    });

    it('enable_money: false + budget_target set -> issue on budget_target', () => {
      try {
        createContainerSchema.parse({ ...eventBase, enable_money: false, budget_target: 500 });
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.some((e) => e.path.join('.') === 'budget_target')).toBe(true);
      }
    });

    it('enable_money: false + budget_target: null -> NO issue (null treated as "not set")', () => {
      expect(() =>
        createContainerSchema.parse({ ...eventBase, enable_money: false, budget_target: null })
      ).not.toThrow();
    });

    it('enable_money: true + budget_target set -> NO issue', () => {
      expect(() =>
        createContainerSchema.parse({ ...eventBase, enable_money: true, budget_target: 500 })
      ).not.toThrow();
    });

    it('enable_money OMITTED (defaults to false) + budget_target set -> refine sees the DEFAULTED value and still rejects', () => {
      // Genuine Zod gotcha: confirms superRefine runs against the
      // post-default value, not the pre-default `undefined`.
      try {
        createContainerSchema.parse({ ...eventBase, budget_target: 500 });
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.some((e) => e.path.join('.') === 'budget_target')).toBe(true);
      }
    });
  });

  describe('updateContainerSchema — no superRefine (cross-field rules NOT re-enforced on update)', () => {
    it('documents the gap: enable_money:false + budget_target set both PASS schema validation on update', () => {
      // Whether the service layer catches this is a separate concern
      // (container.service.js#updateContainer has its own guard) — this
      // schema alone does not.
      expect(() =>
        updateContainerSchema.parse({ enable_money: false, budget_target: 500 })
      ).not.toThrow();
    });

    it('accepts an empty object', () => {
      expect(() => updateContainerSchema.parse({})).not.toThrow();
    });

    it('rejects a cover_photos entry missing url', () => {
      expect(() =>
        updateContainerSchema.parse({ cover_photos: [{ path: '/x' }] })
      ).toThrow(ZodError);
    });

    it('rejects a cover_photos entry without a path', () => {
      expect(() =>
        updateContainerSchema.parse({ cover_photos: [{ url: 'https://x.example/a.png' }] })
      ).toThrow(ZodError);
    });

    it('rejects more than 10 cover_photos', () => {
      const photos = Array.from({ length: 11 }, () => ({ url: 'https://x.example/a.png', path: 'p' }));
      expect(() => updateContainerSchema.parse({ cover_photos: photos })).toThrow(ZodError);
    });

    it('rejects a cover_photos entry with a non-URL url', () => {
      expect(() =>
        updateContainerSchema.parse({ cover_photos: [{ url: 'not-a-url', path: '/x' }] })
      ).toThrow(ZodError);
    });
  });

  describe('completeContainerSchema', () => {
    it('defaults outcome_files to an empty array when omitted', () => {
      const result = completeContainerSchema.parse({});
      expect(result.outcome_files).toEqual([]);
    });

    it('rejects more than 10 outcome_files', () => {
      const files = Array.from({ length: 11 }, (_, i) => ({
        url: `f${i}`, name: `f${i}.png`, size: 10, mime_type: 'image/png',
      }));
      expect(() => completeContainerSchema.parse({ outcome_files: files })).toThrow(ZodError);
    });

    it('requires a path or a url on each outcome file', () => {
      expect(() => completeContainerSchema.parse({ outcome_files: [{ name: 'a.png', size: 1, mime_type: 'image/png' }] })).toThrow(ZodError);
    });

    it('accepts an outcome file that carries only a storage path', () => {
      expect(() => completeContainerSchema.parse({ outcome_files: [{ path: 'workspaces/w/outcome/c/f.png', name: 'a.png', size: 1, mime_type: 'image/png' }] })).not.toThrow();
    });

    it.each(['text/html', 'image/svg+xml', 'application/javascript', ''])('rejects outcome file mime_type %p', (mime) => {
      expect(() => completeContainerSchema.parse({ outcome_files: [{ path: 'p', name: 'a', size: 1, mime_type: mime }] })).toThrow(ZodError);
    });

    it('rejects a negative or over-limit outcome file size', () => {
      expect(() => completeContainerSchema.parse({ outcome_files: [{ path: 'p', name: 'a', size: -1, mime_type: 'image/png' }] })).toThrow(ZodError);
      expect(() => completeContainerSchema.parse({ outcome_files: [{ path: 'p', name: 'a', size: 50 * 1024 * 1024 + 1, mime_type: 'image/png' }] })).toThrow(ZodError);
    });

    it('rejects a blank outcome file name', () => {
      expect(() => completeContainerSchema.parse({ outcome_files: [{ path: 'p', name: '   ', size: 1, mime_type: 'image/png' }] })).toThrow(ZodError);
    });

    it('accepts exactly 10 outcome_files (boundary)', () => {
      const files = Array.from({ length: 10 }, (_, i) => ({
        url: `f${i}`, name: `f${i}.png`, size: 10, mime_type: 'image/png',
      }));
      expect(() => completeContainerSchema.parse({ outcome_files: files })).not.toThrow();
    });
  });

  describe('convertToRecurringSchema — no superRefine needed (fields required directly)', () => {
    it('accepts a valid payload', () => {
      expect(() =>
        convertToRecurringSchema.parse({ recurrence_cadence: 'monthly', recurrence_start: '2026-01-01' })
      ).not.toThrow();
    });

    it('throws a standard required-field error (not a custom refine message) when recurrence_cadence is omitted', () => {
      try {
        convertToRecurringSchema.parse({ recurrence_start: '2026-01-01' });
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.some((e) => e.path.join('.') === 'recurrence_cadence')).toBe(true);
      }
    });

    it('throws a standard required-field error when recurrence_start is omitted', () => {
      try {
        convertToRecurringSchema.parse({ recurrence_cadence: 'monthly' });
        throw new Error('expected parse to throw');
      } catch (err) {
        expect(err).toBeInstanceOf(ZodError);
        expect(err.errors.some((e) => e.path.join('.') === 'recurrence_start')).toBe(true);
      }
    });

    it('defaults carry_forward_unpaid to false', () => {
      const result = convertToRecurringSchema.parse({
        recurrence_cadence: 'monthly',
        recurrence_start: '2026-01-01',
      });
      expect(result.carry_forward_unpaid).toBe(false);
    });
  });
});

describe('workspace timezone (RISK-004)', () => {
  const base = { name: 'The Smiths', base_currency: 'NGN' };

  it('accepts an IANA timezone on create and update', () => {
    expect(createWorkspaceSchema.safeParse({ ...base, timezone: 'Africa/Lagos' }).success).toBe(true);
    expect(updateWorkspaceSchema.safeParse({ timezone: 'America/New_York' }).success).toBe(true);
  });

  it('timezone is optional (defaults to UTC in the database)', () => {
    expect(createWorkspaceSchema.safeParse(base).success).toBe(true);
  });

  it('rejects things that are not timezones, with a helpful message', () => {
    const r = updateWorkspaceSchema.safeParse({ timezone: 'Lagos time' });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error.issues)).toMatch(/valid timezone/i);
    expect(updateWorkspaceSchema.safeParse({ timezone: '' }).success).toBe(false);
  });

  // ── EP-21: inputs the database cannot store must be readable 400s ─────────────
  describe('EP-21 input bounds', () => {
    const ev = (over) => ({ container_type: 'event', enable_money: true, ...over });
    const pool = (over) => ({ container_type: 'recurring', recurrence_cadence: 'weekly', recurrence_start: '2026-01-01', ...over });
    const bad = (schema, payload) => schema.safeParse(payload).success === false;

    it('(a) a whitespace-only name is rejected and names are stored trimmed', () => {
      expect(bad(createContainerSchema, ev({ name: '     ' }))).toBe(true);
      expect(bad(updateContainerSchema, { name: '   ' })).toBe(true);
      expect(createContainerSchema.parse(ev({ name: '  Reunion  ' })).name).toBe('Reunion');
    });

    it('(b) a sub-cent budget is rejected, not stored as 0.00', () => {
      expect(bad(createContainerSchema, ev({ name: 'Trip', budget_target: 0.001 }))).toBe(true);
      expect(bad(createContainerSchema, ev({ name: 'Trip', budget_target: 10.555 }))).toBe(true);
      expect(createContainerSchema.safeParse(ev({ name: 'Trip', budget_target: 10.5 })).success).toBe(true);
      expect(createContainerSchema.safeParse(ev({ name: 'Trip', budget_target: 0.01 })).success).toBe(true);
    });

    it('(c) a budget that overflows numeric(15,2) is rejected', () => {
      expect(bad(createContainerSchema, ev({ name: 'Trip', budget_target: 1e15 }))).toBe(true);
      expect(bad(updateContainerSchema, { budget_target: 1e15 })).toBe(true);
      expect(createContainerSchema.safeParse(ev({ name: 'Trip', budget_target: 999999999999.99 })).success).toBe(true);
    });

    it('(d) a NUL character in any text field is rejected', () => {
      expect(bad(createContainerSchema, ev({ name: 'ab\u0000cd' }))).toBe(true);
      expect(bad(createContainerSchema, ev({ name: 'ok name', description: 'x\u0000y' }))).toBe(true);
      expect(bad(completeContainerSchema, { outcome_details: 'a\u0000b' })).toBe(true);
      expect(bad(createMemberSchema, { display_name: 'a\u0000b' })).toBe(true);
    });

    it('(e) an impossible event_date such as year 0000 is rejected', () => {
      expect(bad(createContainerSchema, ev({ name: 'Trip', event_date: '0000-01-01' }))).toBe(true);
      expect(bad(createContainerSchema, ev({ name: 'Trip', event_date: '9999-12-31' }))).toBe(true);
      expect(createContainerSchema.safeParse(ev({ name: 'Trip', event_date: '2026-06-01' })).success).toBe(true);
    });

    it('(f) a recurrence_end before recurrence_start is rejected on create and on convert', () => {
      const r = createContainerSchema.safeParse(pool({ name: 'Dues', recurrence_end: '2025-12-31' }));
      expect(r.success).toBe(false);
      expect(JSON.stringify(r.error.issues)).toMatch(/on or after the start date/);
      expect(createContainerSchema.safeParse(pool({ name: 'Dues', recurrence_end: '2026-01-01' })).success).toBe(true);
      expect(bad(convertToRecurringSchema, { recurrence_cadence: 'monthly', recurrence_start: '2026-02-01', recurrence_end: '2026-01-01' })).toBe(true);
    });

    it('(g) recurrence_days must be a whole number of days, at most 366', () => {
      expect(bad(createContainerSchema, pool({ name: 'Dues', recurrence_cadence: 'custom', recurrence_days: 1e12 }))).toBe(true);
      expect(bad(createContainerSchema, pool({ name: 'Dues', recurrence_cadence: 'custom', recurrence_days: 2.5 }))).toBe(true);
      expect(bad(convertToRecurringSchema, { recurrence_cadence: 'custom', recurrence_days: 400, recurrence_start: '2026-01-01' })).toBe(true);
      expect(createContainerSchema.safeParse(pool({ name: 'Dues', recurrence_cadence: 'custom', recurrence_days: 14 })).success).toBe(true);
    });
  });
});


// ── Audit-log query validation (Activities, ACT-01 / ACT-03) ─────────────────
describe('auditLogQuerySchema / auditLogExportQuerySchema', () => {
  const { auditLogQuerySchema, auditLogExportQuerySchema, AUDIT_EXPORT_MAX_ROWS } = require('../../../src/validators/workspace.validator');
  const UUID = '8b2f6c1e-1111-4a2b-9c3d-0123456789ab';
  const firstError = (schema, q) => { const r = schema.safeParse(q); return r.success ? null : r.error.errors[0]; };

  it('accepts an empty query and the UI\'s date-only and instant bounds', () => {
    expect(auditLogQuerySchema.safeParse({}).success).toBe(true);
    expect(auditLogQuerySchema.safeParse({ from: '2026-03-10', to: '2026-03-10' }).success).toBe(true);
    expect(auditLogQuerySchema.safeParse({ from: '2026-03-09T23:00:00.000Z', to: '2026-03-10T22:59:59.999999Z' }).success).toBe(true);
    expect(auditLogQuerySchema.safeParse({ from: '2026-03-10T00:00:00+01:00' }).success).toBe(true);
  });

  it.each(['garbage', '2026-02-30', '2026-13-01', '10/03/2026', '2026-03-10T00:00:00', '1800-01-01', '2300-01-01'])(
    'rejects %s as a date bound with a 400-style message', (bad) => {
      expect(firstError(auditLogQuerySchema, { from: bad })).toMatchObject({ path: ['from'] });
      expect(firstError(auditLogQuerySchema, { to: bad })).toMatchObject({ path: ['to'] });
    });

  it('rejects an actor_member_id that is not a uuid, accepts one that is', () => {
    expect(firstError(auditLogQuerySchema, { actor_member_id: 'not-a-uuid' })).toMatchObject({ path: ['actor_member_id'] });
    expect(auditLogQuerySchema.safeParse({ actor_member_id: UUID }).success).toBe(true);
  });

  it('treats empty-string filters as "not set"', () => {
    const r = auditLogQuerySchema.parse({ action: '', actor_member_id: '', from: '', to: '' });
    expect(r.action).toBeUndefined();
    expect(r.actor_member_id).toBeUndefined();
    expect(r.from).toBeUndefined();
    expect(r.to).toBeUndefined();
  });

  it('an unknown action string is allowed (it simply matches nothing)', () => {
    expect(auditLogQuerySchema.safeParse({ action: 'does.not.exist' }).success).toBe(true);
  });

  it('rejects an over-long or NUL-containing action', () => {
    expect(firstError(auditLogQuerySchema, { action: 'a'.repeat(101) })).toMatchObject({ path: ['action'] });
    expect(firstError(auditLogQuerySchema, { action: 'a\u0000b' })).toMatchObject({ path: ['action'] });
  });

  it('keeps page / per_page untouched (pagination.js already clamps them)', () => {
    expect(auditLogQuerySchema.parse({ page: 'abc', per_page: '-4' })).toMatchObject({ page: 'abc', per_page: '-4' });
  });

  describe('export limit', () => {
    it.each([['1', 1], ['1000', 1000], [String(AUDIT_EXPORT_MAX_ROWS), AUDIT_EXPORT_MAX_ROWS]])('accepts %s', (raw, n) => {
      expect(auditLogExportQuerySchema.parse({ limit: raw }).limit).toBe(n);
    });

    it('is optional', () => {
      expect(auditLogExportQuerySchema.parse({}).limit).toBeUndefined();
      expect(auditLogExportQuerySchema.parse({ limit: '' }).limit).toBeUndefined();
    });

    it.each(['abc', '0', '-5', '1.5', String(AUDIT_EXPORT_MAX_ROWS + 1), '1e9', 'NaN', 'Infinity'])('rejects %s', (bad) => {
      expect(firstError(auditLogExportQuerySchema, { limit: bad })).toMatchObject({ path: ['limit'] });
    });

    it('validates the filters too, so a bad filter is a 400 instead of an empty CSV', () => {
      expect(firstError(auditLogExportQuerySchema, { from: 'garbage' })).toMatchObject({ path: ['from'] });
      expect(firstError(auditLogExportQuerySchema, { actor_member_id: 'not-a-uuid' })).toMatchObject({ path: ['actor_member_id'] });
    });
  });
});

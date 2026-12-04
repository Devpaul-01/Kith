const v = require('../../../src/validators/participant-batch.validator');
const { batchContext, batchEntry, batchArgs, memberEntry, CONTAINER_ID, MEMBER_A, MEMBER_B, MEMBER_C } = require('../../helpers/agent-participant-batch');

const PROPOSAL = '99999999-9999-4999-8999-999999999999';
const OTHER = '44444444-4444-4444-8444-444444444444';
const ids = (n) => Array.from({ length: n }, (_x, i) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(i).padStart(12, '0')}`);

describe('participantBatchTargetSchema', () => {
  it('lowercases ids and accepts 1 to 10 distinct members', () => {
    expect(v.participantBatchTargetSchema.parse({ container_id: CONTAINER_ID.toUpperCase(), member_ids: [MEMBER_A.toUpperCase()] }))
      .toEqual({ container_id: CONTAINER_ID, member_ids: [MEMBER_A] });
    expect(v.participantBatchTargetSchema.safeParse({ container_id: CONTAINER_ID, member_ids: ids(10) }).success).toBe(true);
  });
  it.each([
    [{ container_id: CONTAINER_ID, member_ids: [] }], [{ container_id: CONTAINER_ID, member_ids: ids(11) }],
    [{ container_id: CONTAINER_ID, member_ids: [MEMBER_A, MEMBER_A] }], [{ container_id: CONTAINER_ID, member_ids: [MEMBER_A, MEMBER_A.toUpperCase()] }],
    [{ container_id: CONTAINER_ID }], [{ member_ids: [MEMBER_A] }], [{ container_id: 'x', member_ids: [MEMBER_A] }],
    [{ container_id: CONTAINER_ID, member_ids: ['x'] }], [{ container_id: CONTAINER_ID, member_ids: [MEMBER_A], extra: 1 }],
  ])('rejects %j', (value) => expect(v.participantBatchTargetSchema.safeParse(value).success).toBe(false));
});

describe('participantBatchArgumentsSchema', () => {
  it('defaults flags to false, trims text and turns empty clearable text into null', () => {
    expect(v.participantBatchArgumentsSchema.parse({ participants: [{ workspace_member_id: MEMBER_A, role: '  Host ', notes: '  ' }] }))
      .toEqual({ participants: [{ workspace_member_id: MEMBER_A, money_enabled: false, tasks_enabled: false, role: 'Host', notes: null }] });
  });
  it.each([
    [{ participants: [] }], [{ participants: Array.from({ length: 11 }, (_x, i) => batchEntry(ids(11)[i])) }], [{}], [null], [[]],
    [{ participants: [{ ...batchEntry(MEMBER_A), target_amount: '1' }] }], [{ participants: [{ ...batchEntry(MEMBER_A), exclude_from_public: true }] }],
    [{ participants: [{ ...batchEntry(MEMBER_A), money_enabled: 'true' }] }], [{ participants: [{ ...batchEntry(MEMBER_A), role: 'r'.repeat(81) }] }],
    [{ participants: [{ ...batchEntry(MEMBER_A), notes: 'n'.repeat(501) }] }], [{ participants: [{ ...batchEntry(MEMBER_A), role: 'bad\u0000' }] }],
    [{ participants: [{ money_enabled: true }] }], [{ participants: [batchEntry('x')] }], [{ participants: [batchEntry(MEMBER_A)], container_id: CONTAINER_ID }],
  ])('rejects %j', (value) => expect(v.participantBatchArgumentsSchema.safeParse(value).success).toBe(false));
  it('accepts exactly-maximum role and notes lengths', () => {
    expect(v.participantBatchArgumentsSchema.safeParse({ participants: [{ ...batchEntry(MEMBER_A), role: 'r'.repeat(80), notes: 'n'.repeat(500) }] }).success).toBe(true);
  });
});

describe('participantBatchId', () => {
  it('is a deterministic v4-shaped UUID per proposal and member', () => {
    const a = v.participantBatchId(PROPOSAL, MEMBER_A);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(v.participantBatchId(PROPOSAL, MEMBER_A)).toBe(a);
    expect(v.participantBatchId(PROPOSAL, MEMBER_B)).not.toBe(a);
    expect(v.participantBatchId(OTHER, MEMBER_A)).not.toBe(a);
  });
});

describe('participantBatchParametersFromArgs', () => {
  it('stores rows in selection order with full canonical fields', () => {
    const reversed = { participants: [batchEntry(MEMBER_C, { role: 'Driver' }), batchEntry(MEMBER_B), batchEntry(MEMBER_A, { tasks_enabled: true })] };
    expect(v.participantBatchParametersFromArgs(batchContext(), reversed)).toEqual({ container_id: CONTAINER_ID, participants: [
      { workspace_member_id: MEMBER_A, money_enabled: false, tasks_enabled: true, role: null, notes: null },
      { workspace_member_id: MEMBER_B, money_enabled: false, tasks_enabled: false, role: null, notes: null },
      { workspace_member_id: MEMBER_C, money_enabled: false, tasks_enabled: false, role: 'Driver', notes: null },
    ] });
  });
  it.each([
    ['an omitted member', { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_B)] }],
    ['an extra member', { participants: [...batchArgs().participants, batchEntry(OTHER)] }],
    ['a substituted member', { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_B), batchEntry(OTHER)] }],
    ['a duplicated member', { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_A), batchEntry(MEMBER_C)] }],
  ])('requires exact coverage: %s', (_label, args) => {
    expect(() => v.participantBatchParametersFromArgs(batchContext(), args)).toThrow(expect.objectContaining({ code: 'VALIDATION_FAILED' }));
  });
});

describe('participantBatchAfter', () => {
  const parameters = (changes) => v.participantBatchParametersFromArgs(batchContext(changes), batchArgs());
  it('projects every row with deterministic IDs, fixed defaults, the adder and on_approval', () => {
    const after = v.participantBatchAfter(batchContext(), parameters(), PROPOSAL);
    expect(after.participants).toHaveLength(3);
    after.participants.forEach((row, i) => expect(row).toEqual({ participant_id: v.participantBatchId(PROPOSAL, [MEMBER_A, MEMBER_B, MEMBER_C][i]),
      container_id: CONTAINER_ID, workspace_member_id: [MEMBER_A, MEMBER_B, MEMBER_C][i], money_enabled: false, tasks_enabled: false,
      role: null, notes: null, exclude_from_public: false, added_by: batchContext().actor_member_id, added_at: 'on_approval' }));
  });
  it('rejects tracking flags the container feature does not allow', () => {
    const flagged = v.participantBatchParametersFromArgs(batchContext(), { participants: [batchEntry(MEMBER_A, { money_enabled: true }), batchEntry(MEMBER_B), batchEntry(MEMBER_C)] });
    expect(() => v.participantBatchAfter(batchContext({ enable_money: false }), flagged, PROPOSAL)).toThrow(expect.objectContaining({ code: 'BUSINESS_RULE_VIOLATION' }));
    const tasks = v.participantBatchParametersFromArgs(batchContext(), { participants: [batchEntry(MEMBER_A), batchEntry(MEMBER_B), batchEntry(MEMBER_C, { tasks_enabled: true })] });
    expect(() => v.participantBatchAfter(batchContext({ enable_tasks: false }), tasks, PROPOSAL)).toThrow(expect.objectContaining({ code: 'BUSINESS_RULE_VIOLATION' }));
  });
  it('rejects a different container, member order or coverage', () => {
    expect(() => v.participantBatchAfter(batchContext(), { ...parameters(), container_id: OTHER }, PROPOSAL)).toThrow();
    expect(() => v.participantBatchAfter(batchContext(), { ...parameters(), participants: [...parameters().participants].reverse() }, PROPOSAL)).toThrow();
    expect(() => v.participantBatchAfter(batchContext(), { ...parameters(), participants: parameters().participants.slice(1) }, PROPOSAL)).toThrow();
  });
});

describe('participantBatchResultMatches and schemas', () => {
  const proposal = () => { const parameters = v.participantBatchParametersFromArgs(batchContext(), batchArgs());
    return { after: v.participantBatchAfter(batchContext(), parameters, PROPOSAL) }; };
  const result = (changes = {}) => ({ participants: proposal().after.participants.map((row, i) => ({ ...row, added_at: '2026-11-15T12:02:00.000Z', ...(changes[i] || {}) })) });
  it('matches only the exact planned rows with one shared timestamp', () => {
    expect(v.participantBatchResultMatches(proposal(), result())).toBe(true);
    expect(v.participantBatchResultMatches(proposal(), result({ 1: { money_enabled: true } }))).toBe(false);
    expect(v.participantBatchResultMatches(proposal(), result({ 2: { added_at: '2026-11-15T12:03:00.000Z' } }))).toBe(false);
    expect(v.participantBatchResultMatches(proposal(), { participants: result().participants.slice(1) })).toBe(false);
    expect(v.participantBatchResultMatches(proposal(), { participants: [...result().participants].reverse() })).toBe(false);
    expect(v.participantBatchResultMatches(proposal(), null)).toBe(false);
  });
  it('requires exclude_from_public to be false and rejects unknown fields on rows', () => {
    expect(v.participantBatchRowSchema.safeParse({ ...result().participants[0], exclude_from_public: true }).success).toBe(false);
    expect(v.participantBatchRowSchema.safeParse({ ...result().participants[0], extra: 1 }).success).toBe(false);
  });
  it('maps a stored row to the receipt shape using the row id and drops unknown fields', () => {
    const row = { id: 'x', container_id: CONTAINER_ID, workspace_member_id: MEMBER_A, secret: 'PRIVATE' };
    expect(v.participantBatchRowState(row)).toEqual(expect.objectContaining({ participant_id: 'x', container_id: CONTAINER_ID }));
    expect(v.participantBatchRowState(row)).not.toHaveProperty('secret');
    expect(() => v.participantBatchRowState(undefined)).not.toThrow();
  });
});

describe('participantBatchContextSchema', () => {
  it('requires an active event or recurring container, an admin actor and distinct members', () => {
    expect(v.participantBatchContextSchema.safeParse(batchContext({ container_type: 'recurring' })).success).toBe(true);
    for (const changes of [{ container_status: 'archived' }, { container_type: 'other' }, { member_role: 'member' }, { members: [] },
      { members: [memberEntry(MEMBER_A), memberEntry(MEMBER_A)] }, { members: ids(11).map((id) => memberEntry(id)) }, { extra: 1 }]) {
      expect(v.participantBatchContextSchema.safeParse(batchContext(changes)).success).toBe(false);
    }
  });
});

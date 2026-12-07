// Real dispute service with scripted Supabase responses. The database functions that enforce the
// same recurring-cycle rule under lock are covered by the dispute integration suites.
jest.mock('../../../src/config/supabase', () => {
  const instance = require('../../mocks/supabase.mock').mockSupabase();
  return { supabaseAdmin: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/services/audit.service', () => ({ log: jest.fn() }));
jest.mock('../../../src/services/notification.service', () => ({ send: jest.fn() }));

const disputes = require('../../../src/services/dispute.service');
const { disputeScopeConsistent } = require('../../../src/validators/dispute-raise.validator');
const { resolutionContextMatches } = require('../../../src/validators/dispute-resolve.validator');
const raiseFx = require('../../helpers/agent-dispute-raise');
const resolveFx = require('../../helpers/agent-dispute-resolve');
const db = require('../../../src/config/supabase').__mockInstance;

const CYCLE_ID = '77777777-7777-4777-8777-777777777771';
const FOREIGN_CYCLE = '77777777-7777-4777-8777-777777777772';
const response = (data) => ({ data, error: null });
const cycleRow = (overrides = {}) => ({ id: CYCLE_ID, container_id: raiseFx.CONTAINER_ID, ...overrides });

describe('scope consistency rule', () => {
  const raise = (type, cycle) => raiseFx.raiseContext({ container_type: type, entry: raiseFx.entrySnapshot({ cycle_id: cycle }) });
  it.each([
    ['event', null, true], ['recurring', CYCLE_ID, true], ['event', CYCLE_ID, false], ['recurring', null, false],
    ['archive', CYCLE_ID, false], ['archive', null, false],
  ])('%s container with cycle %s is consistent: %s', (type, cycle, expected) => {
    expect(disputeScopeConsistent(raise(type, cycle))).toBe(expected);
  });
  it('is enforced by the resolve context matcher too', () => {
    const base = resolveFx.resolveContext();
    expect(resolutionContextMatches(base)).toBe(true);
    expect(resolutionContextMatches({ ...base, container_type: 'recurring' })).toBe(false);
    expect(resolutionContextMatches({ ...base, container_type: 'recurring', entry: { ...base.entry, cycle_id: CYCLE_ID } })).toBe(true);
    expect(resolutionContextMatches({ ...base, entry: { ...base.entry, cycle_id: CYCLE_ID } })).toBe(false);
  });
});

describe('raise context for a recurring contribution', () => {
  const actor = raiseFx.context();
  const caller = () => ({ workspaceId: actor.workspace.id, containerId: raiseFx.CONTAINER_ID, entryId: raiseFx.ENTRY_ID,
    callerId: actor.member.id, userId: actor.userId, isAdmin: false });
  // workspace, actor, container, entry, cycle, open-dispute lookup
  const script = ({ container = {}, entry = {}, cycle = response(cycleRow()) } = {}) => db.mockResponses(
    response(raiseFx.workspaceRow()), response(raiseFx.member()),
    response(raiseFx.containerRow({ container_type: 'recurring', ...container })),
    response(raiseFx.entryRow({ cycle_id: CYCLE_ID, ...entry })), cycle, response(null));
  beforeEach(() => db.reset());

  it('returns the exact recurring review with its cycle', async () => {
    script();
    await expect(disputes.getRaiseDisputeContext(caller())).resolves.toEqual(raiseFx.raiseContext({
      container_type: 'recurring', entry: raiseFx.entrySnapshot({ cycle_id: CYCLE_ID }) }));
    const cycleCall = db.getCalls().filter((c) => c.method === 'eq').map((c) => c.args.join('='));
    expect(cycleCall).toEqual(expect.arrayContaining([`id=${CYCLE_ID}`, `container_id=${raiseFx.CONTAINER_ID}`]));
  });

  it('keeps event behavior unchanged: no cycle read', async () => {
    db.mockResponses(response(raiseFx.workspaceRow()), response(raiseFx.member()), response(raiseFx.containerRow()),
      response(raiseFx.entryRow()), response(null));
    await expect(disputes.getRaiseDisputeContext(caller())).resolves.toEqual(raiseFx.raiseContext());
    expect(db.client.from).not.toHaveBeenCalledWith('container_cycles');
  });

  it.each([
    ['a recurring entry with no cycle', { entry: { cycle_id: null } }, 'BUSINESS_RULE_VIOLATION'],
    ['a cycle of another container', { cycle: response(null) }, 'BUSINESS_RULE_VIOLATION'],
    ['an archived container', { container: { status: 'archived' } }, 'BUSINESS_RULE_VIOLATION'],
    ['a malformed cycle row', { cycle: response({ id: CYCLE_ID }) }, 'DISPUTE_RAISE_UNAVAILABLE'],
    ['a cycle row of another container', { cycle: response(cycleRow({ container_id: FOREIGN_CYCLE })) }, 'DISPUTE_RAISE_UNAVAILABLE'],
    ['a cycle read error', { cycle: { data: null, error: { message: 'boom' } } }, 'DISPUTE_RAISE_UNAVAILABLE'],
  ])('refuses %s', async (_label, options, code) => {
    script(options);
    await expect(disputes.getRaiseDisputeContext(caller())).rejects.toMatchObject({ code });
  });

  it('refuses an event contribution that claims a cycle', async () => {
    db.mockResponses(response(raiseFx.workspaceRow()), response(raiseFx.member()), response(raiseFx.containerRow()),
      response(raiseFx.entryRow({ cycle_id: CYCLE_ID })));
    await expect(disputes.getRaiseDisputeContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });
});

describe('resolve context for a recurring contribution', () => {
  const actor = resolveFx.adminContext();
  const caller = () => ({ workspaceId: actor.workspace.id, disputeId: resolveFx.DISPUTE_ID, callerId: actor.member.id,
    userId: actor.userId, isAdmin: true });
  // workspace, actor, dispute, entry, container, cycle, contributor
  const script = ({ container = {}, entry = {}, cycle = response(cycleRow({ container_id: resolveFx.CONTAINER_ID })) } = {}) => db.mockResponses(
    response(resolveFx.workspaceRow()), response(resolveFx.adminMember()), response(resolveFx.disputeRow()),
    response(resolveFx.entryRow({ cycle_id: CYCLE_ID, ...entry })),
    response(resolveFx.containerRow({ container_type: 'recurring', ...container })), cycle, response(resolveFx.contributorRow()));
  beforeEach(() => db.reset());

  it('returns the exact recurring resolution review', async () => {
    script();
    const context = await disputes.getResolveDisputeContext(caller());
    expect(context).toMatchObject({ container_type: 'recurring', entry: { cycle_id: CYCLE_ID, status: 'disputed' } });
    expect(resolutionContextMatches(context)).toBe(true);
  });

  it.each([
    ['a recurring entry with no cycle', { entry: { cycle_id: null } }],
    ['a cycle of another container', { cycle: response(null) }],
    ['an archived container', { container: { status: 'archived' } }],
  ])('refuses %s', async (_label, options) => {
    script(options);
    await expect(disputes.getResolveDisputeContext(caller())).rejects.toMatchObject({ code: 'BUSINESS_RULE_VIOLATION' });
  });

  it('keeps event behavior unchanged: no cycle read', async () => {
    db.mockResponses(...['workspace', 'actor', 'dispute', 'entry', 'container', 'contributor'].map((name) => response(({
      workspace: resolveFx.workspaceRow, actor: resolveFx.adminMember, dispute: resolveFx.disputeRow, entry: resolveFx.entryRow,
      container: resolveFx.containerRow, contributor: resolveFx.contributorRow })[name]())));
    await expect(disputes.getResolveDisputeContext(caller())).resolves.toEqual(resolveFx.resolveContext());
    expect(db.client.from).not.toHaveBeenCalledWith('container_cycles');
  });
});

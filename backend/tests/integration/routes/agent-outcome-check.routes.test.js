// B-04: after an unclear outcome the app looks for proof itself, and never re-runs the action.
const request = require('supertest');
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');
const { seedContainerWithParticipants, seedLedgerEntry } = require('../../helpers/dbHelper');
const registry = require('../../../src/agent/services/proposal-registry.service');

describe('unclear outcomes', () => {
  const app = getTestApp();
  const h = agentHarness(app);
  const { supabaseAdmin } = h;
  const spies = [];
  afterEach(() => { spies.splice(0).forEach((spy) => spy.mockRestore()); });

  /** The write happens, but its reply is lost (or, with `write: false`, nothing happens). */
  function loseReply(tool, { write = true } = {}) {
    const domain = registry.getDomain(tool);
    const apply = domain.applyProposal;
    const spy = jest.spyOn(domain, 'applyProposal').mockImplementation(async (input) => {
      if (write) await apply(input);
      throw new Error('reply lost');
    });
    spies.push(spy);
    return spy;
  }
  function failNextCheck(tool) {
    const domain = registry.getDomain(tool);
    spies.push(jest.spyOn(domain, 'reconcileProposal').mockRejectedValueOnce(new Error('database away')));
  }

  async function setup() {
    const tenant = await h.seedTenant();
    const member = await tenant.addMember();
    const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: tenant.workspace.id,
      createdBy: tenant.admin.member.id, containerOverrides: { name: 'Wedding', enable_money: true, enable_tasks: true },
      participants: [tenant.admin.member.id, member.member.id].map((id) => ({
        workspace_member_id: id, money_enabled: true, tasks_enabled: true })) });
    return { tenant, member, container };
  }
  const pendingEntry = ({ tenant, member, container }) => seedLedgerEntry(supabaseAdmin, {
    workspace_id: tenant.workspace.id, container_id: container.id, contributor_id: member.member.id,
    recorded_by: member.member.id, original_amount: 500, base_amount: 500,
    original_currency: tenant.workspace.base_currency, status: 'pending' });

  const card = async (ctx, tool, args, selection) => {
    h.queue(h.call(tool, args), h.say('Done.'));
    const res = await h.chat(ctx.tenant, ctx.tenant.admin, 'Please do it', selection);
    expect(res.body.data.proposal).toMatchObject({ tool });
    return res.body.data.proposal;
  };
  const check = (tenant, actor, id) => request(app)
    .post(`/v1/workspaces/${tenant.workspace.id}/agent/proposals/${id}/check`)
    .set('Authorization', actor.authHeader).send({});
  const approve = async (ctx, proposal) => {
    const first = await h.decide(ctx.tenant, ctx.tenant.admin, proposal.id);
    if (proposal.tier !== 4) return first;
    return request(app).post(`/v1/workspaces/${ctx.tenant.workspace.id}/agent/proposals/${proposal.id}/confirm`)
      .set('Authorization', ctx.tenant.admin.authHeader)
      .send({ confirmation_token: first.body.data.confirmation_token, confirmation: 'confirm' });
  };
  const count = async (table, column, value) => (await supabaseAdmin.from(table)
    .select('*', { count: 'exact', head: true }).eq(column, value)).count;

  const CASES = {
    create_container: async (ctx) => [{ name: 'Retreat' }, {}],
    create_task: async (ctx) => [{ title: 'Book venue' }, { selected_task_creation: { container_id: ctx.container.id } }],
    create_ledger_entry: async (ctx) => [{ amount: '250', currency: ctx.tenant.workspace.base_currency },
      { selected_container_id: ctx.container.id }],
    record_contribution_for_member: async (ctx) => [{ amount: '250', currency: ctx.tenant.workspace.base_currency },
      { selected_ledger_on_behalf: { container_id: ctx.container.id, contributor_id: ctx.member.member.id } }],
    confirm_ledger_entry: async (ctx) => [{}, { selected_ledger_entry: {
      container_id: ctx.container.id, entry_id: (await pendingEntry(ctx)).id } }],
    confirm_pending_payments: async (ctx) => {
      await pendingEntry(ctx);
      return [{}, { selected_action: { tool: 'confirm_pending_payments', container_id: ctx.container.id } }];
    },
    announce_to_workspace: async () => [{ title: 'Meeting', body: 'Saturday at 10.' }, {}],
  };

  it.each(Object.keys(CASES))('%s reports done when the write landed but the reply was lost', async (tool) => {
    const ctx = await setup();
    const proposal = await card(ctx, tool, ...await CASES[tool](ctx));
    const spy = loseReply(tool);
    const res = await approve(ctx, proposal);
    expect(res.body.data).toMatchObject({ status: 'executed' });
    expect(res.body.data.result).toBeDefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it.each(Object.keys(CASES))('%s stays unknown when nothing was written', async (tool) => {
    const ctx = await setup();
    const proposal = await card(ctx, tool, ...await CASES[tool](ctx));
    const spy = loseReply(tool, { write: false });
    const res = await approve(ctx, proposal);
    expect(res.body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    const checked = await check(ctx.tenant, ctx.tenant.admin, proposal.id);
    expect(checked.body.data.status).toBe('indeterminate');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('finds out later when the first check could not read, without writing again', async () => {
    const ctx = await setup();
    const proposal = await card(ctx, 'create_task', ...await CASES.create_task(ctx));
    const spy = loseReply('create_task');
    failNextCheck('create_task');
    expect((await approve(ctx, proposal)).body.error.code).toBe('AGENT_PROPOSAL_INDETERMINATE');
    const status = () => request(app).get(`/v1/workspaces/${ctx.tenant.workspace.id}/agent/proposals/${proposal.id}`)
      .set('Authorization', ctx.tenant.admin.authHeader);
    expect((await status()).body.data.status).toBe('indeterminate');

    // Another member cannot see or settle this admin's card.
    expect((await check(ctx.tenant, ctx.member, proposal.id)).status).toBe(404);
    expect((await check(ctx.tenant, ctx.tenant.admin, proposal.id)).body.data.status).toBe('executed');
    expect((await status()).body.data.status).toBe('executed');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await count('container_tasks', 'container_id', ctx.container.id)).toBe(1);
  });

  it('reports done when a second check records the same result at the same moment', async () => {
    const ctx = await setup();
    const proposal = await card(ctx, 'create_container', { name: 'Reunion' }, {});
    loseReply('create_container');
    failNextCheck('create_container'); // the approval itself cannot find out
    await approve(ctx, proposal);

    const domain = registry.getDomain('create_container');
    const reconcile = domain.reconcileProposal;
    let inner;
    spies.push(jest.spyOn(domain, 'reconcileProposal').mockImplementationOnce(async (input) => {
      const result = await reconcile(input);
      // The other check wins the race while this one still holds the old record.
      spies.push(jest.spyOn(domain, 'reconcileProposal').mockImplementationOnce(reconcile));
      inner = await check(ctx.tenant, ctx.tenant.admin, proposal.id);
      return result;
    }));
    const outer = await check(ctx.tenant, ctx.tenant.admin, proposal.id);

    expect(inner.body.data.status).toBe('executed');
    expect(outer.status).toBe(200);
    expect(outer.body.data.status).toBe('executed');
    expect(await count('containers', 'name', 'Reunion')).toBe(1);
  });
});

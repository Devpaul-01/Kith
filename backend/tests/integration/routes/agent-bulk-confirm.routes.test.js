// P-04: confirming many payments in one card, against real services.
const { randomUUID } = require('crypto');
const request = require('supertest');
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');
const { seedContainerWithParticipants, seedLedgerEntry } = require('../../helpers/dbHelper');

describe('confirm_pending_payments', () => {
  const app = getTestApp();
  const h = agentHarness(app);
  const { supabaseAdmin } = h;

  async function setup(amounts = [1000, 2500.5]) {
    const tenant = await h.seedTenant();
    const members = [];
    for (const amount of amounts) members.push({ ...(await tenant.addMember()), amount });
    const { container } = await seedContainerWithParticipants(supabaseAdmin, { workspaceId: tenant.workspace.id,
      createdBy: tenant.admin.member.id, containerOverrides: { name: 'Wedding', enable_money: true },
      participants: members.map((m) => ({ workspace_member_id: m.member.id, money_enabled: true })) });
    const entries = [];
    for (const m of members) {
      entries.push(await seedLedgerEntry(supabaseAdmin, { workspace_id: tenant.workspace.id, container_id: container.id,
        contributor_id: m.member.id, recorded_by: m.member.id, original_amount: m.amount, base_amount: m.amount,
        original_currency: tenant.workspace.base_currency, status: 'pending' }));
    }
    return { tenant, container, entries, members };
  }
  const propose = ({ tenant }) => h.propose(tenant, { tool: 'confirm_pending_payments', target: { query: 'Wedding' } })
    .then(async (first) => {
      // Money targets are never bound without a tap.
      const [candidate] = first.body.data.selection_request.candidates;
      h.queue(h.call('confirm_pending_payments'), h.say('Done.'));
      return h.chat(tenant, tenant.admin, 'That one.', { selected_action: candidate.selection });
    });
  const statuses = async (entries) => Promise.all(entries.map(async (entry) => (await supabaseAdmin
    .from('ledger_entries').select('status').eq('id', entry.id).single()).data.status));
  const confirm = (tenant, id, token) => request(app)
    .post(`/v1/workspaces/${tenant.workspace.id}/agent/proposals/${id}/confirm`)
    .set('Authorization', tenant.admin.authHeader).send({ confirmation_token: token, confirmation: 'confirm' });

  it('confirms nothing until the typed second step, then confirms all of them', async () => {
    const ctx = await setup();
    const res = await propose(ctx);
    const { proposal } = res.body.data;
    expect(proposal).toMatchObject({ tool: 'confirm_pending_payments', tier: 4,
      secondary_confirmation: { phrase: 'confirm' }, after: { confirming: 2, total: '3500.50' } });
    const first = await h.decide(ctx.tenant, ctx.tenant.admin, proposal.id);
    expect(first.body.data.status).toBe('awaiting_confirmation');
    expect(await statuses(ctx.entries)).toEqual(['pending', 'pending']);

    const done = await confirm(ctx.tenant, proposal.id, first.body.data.confirmation_token);
    expect(done.body.data).toMatchObject({ status: 'executed', result: { confirmed_count: 2, requested_count: 2 } });
    expect(await statuses(ctx.entries)).toEqual(['confirmed', 'confirmed']);
  });

  it('can reload the conversation before and after the payments are confirmed', async () => {
    const ctx = await setup();
    const res = await propose(ctx);
    const { proposal } = res.body.data;
    const reload = () => request(app)
      .get(`/v1/workspaces/${ctx.tenant.workspace.id}/agent/conversations/${res.body.data.conversation_id}`)
      .set('Authorization', ctx.tenant.admin.authHeader);
    const card = (page) => page.body.data.messages.find((message) => message.proposal);

    const before = await reload();
    expect(before.status).toBe(200);
    expect(card(before).proposal_status.status).toBe('pending');

    const first = await h.decide(ctx.tenant, ctx.tenant.admin, proposal.id);
    await confirm(ctx.tenant, proposal.id, first.body.data.confirmation_token);
    const after = await reload();
    expect(after.status).toBe(200);
    expect(card(after).proposal_status).toMatchObject({ status: 'executed', result: { confirmed_count: 2, requested_count: 2 } });
  });

  it('changes nothing when a payment changed after the card was made', async () => {
    const ctx = await setup();
    const { proposal } = (await propose(ctx)).body.data;
    const first = await h.decide(ctx.tenant, ctx.tenant.admin, proposal.id);
    await supabaseAdmin.from('ledger_entries').delete().eq('id', ctx.entries[0].id);
    const done = await confirm(ctx.tenant, proposal.id, first.body.data.confirmation_token);
    expect(done.status).toBe(409);
    expect(await statuses(ctx.entries.slice(1))).toEqual(['pending']);
  });

  it('is refused to a member', async () => {
    const ctx = await setup([10]);
    h.queue(h.say('ok'));
    const res = await h.chat(ctx.tenant, ctx.members[0], 'Confirm them', {
      selected_action: { tool: 'confirm_pending_payments', container_id: ctx.container.id } });
    expect(res.status).toBe(403);
  });
});

// A target may be set in any supported currency, while payments are summed in
// the workspace's base currency. What the assistant says when the two differ.
const request = require('supertest');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { seedContainerWithParticipants, seedLedgerEntry } = require('../helpers/dbHelper');

const app = getTestApp();

describe('a naira target in a workspace that keeps its books in another currency', () => {
  const h = auditHarness(app);

  it('does not call a member overdue after she paid the target in full', async () => {
    const w = await h.world();
    const base = (await h.row('workspaces', w.ws)).base_currency;
    expect(base).not.toBe('NGN');
    const made = await seedContainerWithParticipants(h.db, { workspaceId: w.ws, createdBy: w.me,
      containerOverrides: { name: 'Naira Levy', enable_money: true }, participants: [{ workspace_member_id: w.ada.member.id }] });
    const target = await request(app)
      .post(`/v1/workspaces/${w.ws}/containers/${made.container.id}/participants/${made.participants[0].id}/set-target`)
      .set('Authorization', w.admin.authHeader).send({ amount: 100000, currency: 'NGN', due_date: h.day(-7) });
    expect(target.status).toBe(200);
    // Ada pays exactly 100,000 NGN, recorded as 65.00 in the base currency.
    await seedLedgerEntry(h.db, { workspace_id: w.ws, container_id: made.container.id, contributor_id: w.ada.member.id,
      recorded_by: w.me, original_amount: 100000, original_currency: 'NGN', base_amount: 65, status: 'confirmed',
      confirmed_at: new Date().toISOString(), confirmed_by: w.me });

    h.queue(h.call('get_overdue_summary', {}), h.say('Done.'));
    const res = await h.chat(w.tenant, w.admin, 'Who is overdue?');
    expect(res.status).toBe(200);
    const result = h.toolResults().at(-1);
    process.stdout.write(`OUT base=${base} overdue=${JSON.stringify(result)}\n`);
    expect(result.overdue_count).toBe(0);
  });
});

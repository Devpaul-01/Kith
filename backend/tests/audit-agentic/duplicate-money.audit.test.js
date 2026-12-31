// The app refuses a second payment of the same amount from the same person
// within ten minutes, and a reviewed card should describe what will happen.
// Each test states that behaviour for the assistant.
const request = require('supertest');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');

const app = getTestApp();

describe('duplicate money records through the assistant', () => {
  const h = auditHarness(app);
  const out = (name, value) => process.stdout.write(`OUT ${name}: ${JSON.stringify(value)}\n`);
  const card = async (w) => h.proposalOf(await h.proposeWrite(w, { tool: 'create_ledger_entry', query: 'Ada Wedding',
    args: { amount: '64.00', currency: 'USD', note: 'dinner share' } }));
  const entries = (w) => h.rows('ledger_entries', { container_id: w.wedding.id, contributor_id: w.me, original_amount: 64 });

  it('control: the app itself refuses the second identical payment', async () => {
    const w = await h.world();
    const post = () => request(app).post(`/v1/workspaces/${w.ws}/containers/${w.wedding.id}/ledger`)
      .set('Authorization', w.admin.authHeader)
      .send({ entry_type: 'contribution', contributor_id: w.me, original_amount: 64, original_currency: 'USD', base_amount: 64, note: 'dinner share' });
    const first = await post();
    const second = await post();
    out('app', { first: first.status, second: second.status, message: second.body.error?.message });
    expect(first.status).toBeLessThan(300);
    expect(second.status).toBe(409);
  });

  it('control: after a payment in the app, the assistant refuses to prepare the same one', async () => {
    const w = await h.world();
    const first = await request(app).post(`/v1/workspaces/${w.ws}/containers/${w.wedding.id}/ledger`)
      .set('Authorization', w.admin.authHeader)
      .send({ entry_type: 'contribution', contributor_id: w.me, original_amount: 64, original_currency: 'USD', base_amount: 64, note: 'dinner share' });
    expect(first.status).toBeLessThan(300);
    const res = await h.proposeWrite(w, { tool: 'create_ledger_entry', query: 'Ada Wedding',
      args: { amount: '64.00', currency: 'USD', note: 'dinner share' } });
    out('card after app entry', { status: res.status, message: res.body.error?.message });
    expect(h.proposalOf(res)).toBeUndefined();
    expect(await entries(w)).toHaveLength(1);
  });

  it('two cards for one payment cannot both be approved', async () => {
    const w = await h.world();
    const first = await card(w);
    const second = await card(w);
    expect((await h.execute(w, first)).body.data.status).toBe('executed');
    const b = await h.execute(w, second);
    const rows = await entries(w);
    out('two cards', { secondResult: b.body?.data?.status ?? b.body?.error?.code, rows: rows.length });
    expect(rows).toHaveLength(1);
  });

  it('a second correction card does not apply on top of the first one unannounced', async () => {
    const w = await h.world();
    const spec = { tool: 'add_correction', ...require('./cases').CASES.find(([name]) => name === 'add_correction')[1](w) };
    const first = h.proposalOf(await h.proposeWrite(w, spec));
    const second = h.proposalOf(await h.proposeWrite(w, spec));
    const net = async () => (await h.rows('ledger_entries', { container_id: w.wedding.id }))
      .filter((e) => e.corrects_entry_id).map((e) => ({ amount: Number(e.base_amount), type: e.entry_type, corrects: e.corrects_entry_id.slice(0, 8) }));
    const a = await h.execute(w, first);
    expect(a.body.data.status).toBe('executed');
    const b = await h.execute(w, second);
    out('correction', { args: spec.args, cardTwo: { summary: second.summary, before: second.before, after: second.after },
      secondResult: b.body?.data?.status ?? b.body?.error?.code, corrections: await net() });
    expect(b.body.error?.code).toBe('AGENT_PROPOSAL_STALE');
  });
});

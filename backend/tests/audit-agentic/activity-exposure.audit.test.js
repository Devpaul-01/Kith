// Approved agent actions write their parameters (and, from tier 3 up, the whole
// reviewed before/after snapshot) into the audit log. The dashboard returns
// recent audit rows, metadata included, to every role. What can a plain member
// read after an admin uses the assistant?
const request = require('supertest');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { CASES } = require('./cases');

const app = getTestApp();

describe('what a member sees after an admin uses the assistant', () => {
  const h = auditHarness(app);
  const out = (name, value) => process.stdout.write(`OUT ${name}: ${JSON.stringify(value)}\n`);
  const caseFor = (w, tool) => ({ tool, ...CASES.find(([name]) => name === tool)[1](w) });
  const approve = async (w, spec) => {
    const proposal = h.proposalOf(await h.proposeWrite(w, spec));
    expect(proposal).toBeDefined();
    expect((await h.execute(w, proposal)).body.data.status).toBe('executed');
  };
  const dashboardAs = async (w, actor) => {
    const res = await request(app).get(`/v1/workspaces/${w.ws}/dashboard`).set('Authorization', actor.authHeader);
    expect(res.status).toBe(200);
    return res.body.data;
  };

  it.each([
    // [tool, values only an admin or the member concerned should see]
    ['record_contribution_for_member', ['cash from Emeka', '33.00']],
    ['add_correction', ['hall share', 'extra cash found']],
    ['confirm_pending_payments', ['Ngozi Okafor']],
    ['add_dispute_note', ['Receipt checked']],
  ])('after %s', async (tool, privateValues) => {
    const w = await h.world();
    const before = JSON.stringify(await dashboardAs(w, w.tunde));
    await approve(w, caseFor(w, tool));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const data = await dashboardAs(w, w.tunde); // a member with no payments, targets or disputes
    const seen = JSON.stringify(data.recent_activity);
    const leaked = privateValues.filter((value) => seen.includes(value) && !before.includes(value));
    out(tool, { leaked, sample: seen.slice(0, 700) });
    expect(leaked).toEqual([]);
  });

  it.each([
    ['admin-only notes about a member', (w) => ({ tool: 'update_member', query: 'Emeka Obi', args: { admin_notes: 'Behind on dues since the job loss' } }), ['Behind on dues since the job loss']],
    ['who is in arrears', (w) => ({ tool: 'remind_members', query: 'Monthly Dues' }), ['Ngozi Okafor']],
    ['a new member\'s date of birth', (w) => ({ tool: 'create_member', target: false, args: { display_name: 'Cousin Kemi', is_proxy: true, date_of_birth: '1961-04-09', admin_notes: 'Estranged, handle gently' } }), ['1961-04-09', 'Estranged, handle gently']],
  ])('%s', async (label, spec, privateValues) => {
    const w = await h.world();
    await approve(w, spec(w));
    await new Promise((resolve) => setTimeout(resolve, 150));
    const seen = JSON.stringify((await dashboardAs(w, w.tunde)).recent_activity);
    const leaked = privateValues.filter((value) => seen.includes(value));
    out(label, { leaked });
    expect(leaked).toEqual([]);
  });

  it('through the assistant too: a member asking for the dashboard', async () => {
    const w = await h.world();
    await approve(w, caseFor(w, 'record_contribution_for_member'));
    h.requests.length = 0;
    h.queue(h.call('get_dashboard', {}), h.say('Done.'));
    const res = await h.chat(w.tenant, w.tunde, 'What has been happening?');
    expect(res.status).toBe(200);
    const seen = JSON.stringify(h.toolResults().at(-1));
    out('agent get_dashboard as member', { containsNote: seen.includes('cash from Emeka'), containsAmount: seen.includes('33.00') });
    expect(seen).not.toContain('cash from Emeka');
  });
});

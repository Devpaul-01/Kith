// Money totals the assistant reports when a ledger holds more rows than one
// PostgREST response can return. Run the stack with max-rows 1000 (the Supabase
// default): ./start-local-stack.sh 1000
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { seedContainerWithParticipants } = require('../helpers/dbHelper');
const { buildLedgerEntry } = require('../fixtures/factories/ledgerEntry.factory');
const { buildContributorTarget } = require('../fixtures/factories/participant.factory');

const ENTRIES = 1200;
const EACH = 10;
const PAID = ENTRIES * EACH; // 12,000 confirmed, the whole target.
const show = (name, value) => process.stdout.write(`OUT ${name}: ${JSON.stringify(value)}\n`);

describe('money totals past the 1,000-row response cap', () => {
  const h = auditHarness(getTestApp());
  let w;

  // The shared harness removes workspaces after the file, so seed once.
  let fund;
  beforeAll(async () => {
    w = await h.world();
    // A one-time fund where Ada owes exactly what she then pays, due last week.
    const made = await seedContainerWithParticipants(h.db, { workspaceId: w.ws, createdBy: w.me,
      containerOverrides: { name: 'Building Fund', enable_money: true },
      participants: [{ workspace_member_id: w.ada.member.id }] });
    fund = made.container;
    await h.insert('contributor_targets', buildContributorTarget({ container_participant_id: made.participants[0].id,
      container_id: fund.id, workspace_member_id: w.ada.member.id, cycle_id: null, set_by: w.me,
      target_amount: PAID, due_date: h.day(-7) }));
    const rows = Array.from({ length: ENTRIES }, () => buildLedgerEntry({
      workspace_id: w.ws, container_id: fund.id, cycle_id: null, contributor_id: w.ada.member.id,
      recorded_by: w.me, original_amount: EACH, base_amount: EACH, status: 'confirmed',
      confirmed_at: new Date().toISOString(), confirmed_by: w.me,
    }));
    const { error } = await h.db.from('ledger_entries').insert(rows);
    if (error) throw new Error(error.message);
  }, 60000);

  const ask = async (tool, args) => {
    h.requests.length = 0;
    h.queue(h.call(tool, args), h.say('Done.'));
    const res = await h.chat(w.tenant, w.admin, 'How much has been paid?');
    expect(res.status).toBe(200);
    return h.toolResults().at(-1);
  };

  it('control: the database really holds the full amount', async () => {
    const { count } = await h.db.from('ledger_entries').select('*', { count: 'exact', head: true }).eq('container_id', fund.id);
    expect(count).toBe(ENTRIES);
  });

  it('control: get_contribution_report pages and is correct', async () => {
    const result = await ask('get_contribution_report', { scope: 'container', container_id: fund.id });
    show('get_contribution_report', result);
    expect(JSON.stringify(result)).toContain(String(PAID));
  });

  it('get_ledger_summary reports the confirmed total', async () => {
    const result = await ask('get_ledger_summary', { container_id: fund.id });
    show('get_ledger_summary', result);
    expect({ count: result.confirmed_count, total: Number(result.confirmed_base_total) }).toEqual({ count: ENTRIES, total: PAID });
  });

  it('get_container_summary reports what Ada paid and owes', async () => {
    const result = await ask('get_container_summary', { container_id: fund.id });
    show('get_container_summary', result);
    expect(result.total_confirmed_base).toBe(PAID);
    expect(result.participants[0]).toMatchObject({ confirmed_paid_base: PAID, outstanding_base: 0 });
  });

  it('get_member_contribution_summary reports what Ada paid', async () => {
    const result = await ask('get_member_contribution_summary', { member_id: w.ada.member.id });
    show('get_member_contribution_summary', result);
    expect(result.containers.find((c) => c.container_name === 'Building Fund').paid_base_amount).toBe(PAID);
  });

  it('get_overdue_summary does not call a fully paid member overdue', async () => {
    const result = await ask('get_overdue_summary', {});
    show('get_overdue_summary', result);
    expect(result.overdue_count).toBe(0);
  });

  it('get_attention_items does not list a fully paid member as overdue', async () => {
    const result = await ask('get_attention_items', {});
    show('get_attention_items', result.overdue_contributions);
    expect(result.overdue_contributions.member_count).toBe(0);
  });

  it('get_dashboard shows the fund total', async () => {
    const result = await ask('get_dashboard', {});
    const event = result.active_events.find((e) => e.id === fund.id);
    show('get_dashboard', event);
    expect(event.total_confirmed_base).toBe(PAID);
  });

  it('remind_members does not propose chasing a fully paid member', async () => {
    h.queue(h.call('select_target', { purpose: 'remind_members', query: 'Building Fund' }), h.call('remind_members', {}), h.say('Done.'));
    let res = await h.chat(w.tenant, w.admin, 'Remind whoever has not paid into Building Fund');
    const choice = res.body?.data?.reply?.selection_request ?? res.body?.data?.selection_request;
    if (choice) {
      h.queue(h.call('remind_members', {}), h.say('Done.'));
      res = await h.chat(w.tenant, w.admin, 'Remind them', { [choice.selected_field]: choice.candidates[0].selection });
    }
    const proposal = h.proposalOf(res);
    show('remind_members', proposal ? { summary: proposal.summary, view: proposal.before.view } : res.body);
    expect(proposal?.before.view.recipients ?? []).toEqual([]);
  });
});

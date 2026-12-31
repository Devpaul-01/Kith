// Shared fixtures for the agentic audit. Real HTTP, Postgres and Redis; only
// Gemini's chat endpoint is replaced by a queue of scripted replies.
const { randomUUID } = require('crypto');
const request = require('supertest');
const { agentHarness } = require('../helpers/agentActions');
const { seedContainerWithParticipants, seedLedgerEntry, seedGroupWithMembers, seedMilestone, seedInviteLink } = require('../helpers/dbHelper');
const { buildTask } = require('../fixtures/factories/task.factory');
const { buildDispute } = require('../fixtures/factories/dispute.factory');
const { buildNotification } = require('../fixtures/factories/notification.factory');
const { buildContributorTarget } = require('../fixtures/factories/participant.factory');

const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

function auditHarness(app) {
  const h = agentHarness(app);
  const db = h.supabaseAdmin;
  // Every request body the model would have received, so tests can check what it was told.
  const requests = [];
  beforeAll(() => {
    const scripted = global.fetch;
    global.fetch = async (input, init) => {
      if (String(input?.url ?? input).startsWith('https://generativelanguage.googleapis.com')) requests.push(JSON.parse(init.body));
      return scripted(input, init);
    };
  });
  beforeEach(() => { requests.length = 0; });
  /** Parsed tool results the model was given, oldest first. */
  const toolResults = () => [...new Map(requests.flatMap((body) => body.messages)
    .filter((message) => message.role === 'tool').map((message) => [message.tool_call_id, JSON.parse(message.content).data])).values()];

  const insert = async (table, values) => {
    const { data, error } = await db.from(table).insert(values).select().single();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data;
  };
  const row = async (table, id) => (await db.from(table).select('*').eq('id', id).maybeSingle()).data;
  const rows = async (table, filters = {}) => {
    let query = db.from(table).select('*');
    for (const [key, value] of Object.entries(filters)) query = query.eq(key, value);
    const { data, error } = await query;
    if (error) throw new Error(`${table}: ${error.message}`);
    return data;
  };

  /** One workspace with something for every tool to act on. */
  async function world() {
    const tenant = await h.seedTenant();
    const ws = tenant.workspace.id;
    const admin = tenant.admin;
    const me = admin.member.id;
    const ada = await tenant.addMember({ display_name: 'Ngozi Okafor' });
    const emeka = await tenant.addMember({ display_name: 'Emeka Obi' });
    const tunde = await tenant.addMember({ display_name: 'Tunde Bello' });

    const made = await seedContainerWithParticipants(db, { workspaceId: ws, createdBy: me,
      containerOverrides: { name: 'Ada Wedding', enable_money: true, enable_tasks: true, event_date: day(60) },
      participants: [
        { workspace_member_id: me, tasks_enabled: true },
        { workspace_member_id: ada.member.id, tasks_enabled: true },
        { workspace_member_id: emeka.member.id, tasks_enabled: true },
      ] });
    const wedding = made.container;
    const [myPart, adaPart, emekaPart] = made.participants;

    const task = await insert('container_tasks', buildTask({ container_id: wedding.id, created_by: me,
      title: 'Book venue', assigned_to: ada.member.id, due_date: day(30) }));
    const myTask = await insert('container_tasks', buildTask({ container_id: wedding.id, created_by: me,
      title: 'Print programmes', assigned_to: me, due_date: day(20) }));
    const doneTask = await insert('container_tasks', buildTask({ container_id: wedding.id, created_by: me,
      title: 'Order cake', assigned_to: emeka.member.id, status: 'completed',
      completed_at: new Date().toISOString(), completed_by: emeka.member.id }));

    const entryPending = await seedLedgerEntry(db, { workspace_id: ws, container_id: wedding.id,
      contributor_id: ada.member.id, recorded_by: ada.member.id, original_amount: 50, base_amount: 50, note: 'aso ebi deposit' });
    const entryConfirmed = await seedLedgerEntry(db, { workspace_id: ws, container_id: wedding.id,
      contributor_id: emeka.member.id, recorded_by: emeka.member.id, original_amount: 120, base_amount: 120,
      status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: me, note: 'hall share' });
    const entryMine = await seedLedgerEntry(db, { workspace_id: ws, container_id: wedding.id,
      contributor_id: me, recorded_by: me, original_amount: 75, base_amount: 75, note: 'my own deposit' });
    const entryDisputed = await seedLedgerEntry(db, { workspace_id: ws, container_id: wedding.id,
      contributor_id: ada.member.id, recorded_by: ada.member.id, original_amount: 30, base_amount: 30,
      status: 'disputed', note: 'drinks money', confirmed_at: new Date().toISOString(), confirmed_by: me });
    const entryMineConfirmed = await seedLedgerEntry(db, { workspace_id: ws, container_id: wedding.id,
      contributor_id: me, recorded_by: me, original_amount: 45, base_amount: 45, status: 'confirmed',
      confirmed_at: new Date().toISOString(), confirmed_by: me, note: 'my confirmed pledge' });
    const emptyContainer = (await seedContainerWithParticipants(db, { workspaceId: ws, createdBy: me,
      containerOverrides: { name: 'Empty Picnic' } })).container;
    const dispute = await insert('disputes', buildDispute({ workspace_id: ws, ledger_entry_id: entryDisputed.id,
      raised_by: ada.member.id, reason: 'Drinks amount is wrong' }));

    const group = await seedGroupWithMembers(db, { workspaceId: ws, createdBy: me,
      groupOverrides: { name: 'Elders Circle' }, memberIds: [ada.member.id] });
    const invite = await seedInviteLink(db, { workspace_id: ws, created_by: me });
    const milestone = await seedMilestone(db, { workspace_id: ws, created_by: me, title: 'Graduation Party', milestone_date: day(-10) });
    const notification = await insert('notifications', buildNotification({ workspace_id: ws, recipient_id: me,
      title: 'Payment received', body: 'Ngozi sent money' }));
    const contact = await insert('user_contacts', { user_id: admin.member.user_id, type: 'email_secondary',
      value: `spare-${randomUUID().slice(0, 8)}@example.test`, label: 'Spare email' });

    const pool = (await seedContainerWithParticipants(db, { workspaceId: ws, createdBy: me,
      containerOverrides: { name: 'Monthly Dues', container_type: 'recurring', recurrence_cadence: 'monthly',
        recurrence_start: day(-20) },
      participants: [{ workspace_member_id: ada.member.id }, { workspace_member_id: emeka.member.id }] }));
    const cycle = await insert('container_cycles', { container_id: pool.container.id, cycle_number: 1,
      cycle_start: day(-20), cycle_end: day(10), status: 'open' });
    await insert('contributor_targets', buildContributorTarget({ container_participant_id: pool.participants[0].id,
      container_id: pool.container.id, workspace_member_id: ada.member.id, cycle_id: cycle.id, set_by: me, target_amount: 40 }));

    // Admin-only text and one audit row, so visibility and audit reads have something to find.
    await db.from('workspace_members').update({ admin_notes: 'SECRET-ADMIN-NOTE' }).eq('id', emeka.member.id);
    await db.from('workspace_members').update({ admin_notes: 'SECRET-SELF-NOTE' }).eq('id', ada.member.id);
    await db.from('container_tasks').update({ admin_note: 'TASK-ADMIN-NOTE' }).eq('id', task.id);
    await insert('audit_log', { workspace_id: ws, actor_user_id: admin.member.user_id, actor_member_id: me,
      action: 'container.created', target_type: 'container', target_id: wedding.id });
    const emekaEmail = (await db.from('users').select('email').eq('id', emeka.member.user_id).single()).data.email;

    return { tenant, ws, admin, emekaEmail, me, ada, emeka, tunde, wedding, myPart, adaPart, emekaPart, task, myTask, doneTask,
      entryPending, entryConfirmed, entryMine, entryMineConfirmed, emptyContainer, entryDisputed, dispute, group, invite, milestone, notification, contact,
      pool: pool.container, poolAdaPart: pool.participants[0], poolEmekaPart: pool.participants[1], cycle };
  }

  /**
   * Drive one write tool the way the UI does: the model picks a target (when
   * the tool needs one), the user taps the candidate if a picker comes back,
   * then the model calls the write tool. Returns the last chat response.
   */
  async function proposeWrite(w, { tool, query, memberQuery, args = {}, actor = w.admin, pick = 0, target = true }) {
    const message = 'Please do it';
    if (!target) {
      h.queue(h.call(tool, args), h.say('Done.'));
      return h.chat(w.tenant, actor, message);
    }
    h.queue(h.call('select_target', { purpose: tool, ...(query ? { query } : {}), ...(memberQuery ? { member_query: memberQuery } : {}) }),
      h.call(tool, args), h.say('Done.'));
    const first = await h.chat(w.tenant, actor, message);
    const choice = first.body?.data?.reply?.selection_request ?? first.body?.data?.selection_request;
    if (!choice) return first;
    h.queue(h.call(tool, args), h.say('Done.'));
    return h.chat(w.tenant, actor, message, { [choice.selected_field]: choice.candidates[pick].selection });
  }

  const proposalOf = (res) => res.body?.data?.proposal ?? res.body?.data?.reply?.proposal;
  const agentBase = (w) => `/v1/workspaces/${w.ws}/agent`;

  /** Approve, and type the confirmation when the card asks for it. */
  async function execute(w, proposal, actor = w.admin) {
    let res = await h.decide(w.tenant, actor, proposal.id, 'approve');
    if (res.body?.data?.status === 'awaiting_confirmation') {
      res = await request(app).post(`${agentBase(w)}/proposals/${proposal.id}/confirm`)
        .set('Authorization', actor.authHeader)
        .send({ confirmation_token: res.body.data.confirmation_token, confirmation: 'confirm' });
    }
    return res;
  }

  return { ...h, db, insert, row, rows, world, proposeWrite, proposalOf, execute, agentBase, day, requests, toolResults };
}

module.exports = { auditHarness };

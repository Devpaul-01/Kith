// How a turn ends when a read cannot be answered: a record that no longer
// exists, or a result that is larger than the 64 KB a tool may return.
// Each test states the behaviour a user should get.
const request = require('supertest');
const { randomUUID } = require('crypto');
const { getTestApp } = require('../helpers/testApp');
const { auditHarness } = require('./world');
const { seedContainerWithParticipants } = require('../helpers/dbHelper');
const { buildMember } = require('../fixtures/factories/member.factory');
const { buildLedgerEntry } = require('../fixtures/factories/ledgerEntry.factory');

const app = getTestApp();
const out = (name, value) => process.stdout.write(`OUT ${name}: ${JSON.stringify(value)}\n`);

describe('reading something that is not there', () => {
  const h = auditHarness(app);
  const outcome = (res) => ({ status: res.status, code: res.body.error?.code, message: res.body.error?.message });

  const read = async (w, tool, args, extra) => {
    h.queue(h.call(tool, args), h.say('I could not find that.'));
    return h.chat(w.tenant, w.admin, 'Show me', extra);
  };

  it('a task deleted since it was last discussed', async () => {
    const w = await h.world();
    const args = { container_id: w.wedding.id, task_id: w.task.id };
    const first = await read(w, 'get_task', args);
    expect(first.status).toBe(200);
    const gone = await request(app).delete(`/v1/workspaces/${w.ws}/containers/${w.wedding.id}/tasks/${w.task.id}`)
      .set('Authorization', w.admin.authHeader);
    expect(gone.status).toBeLessThan(300);
    const second = await read(w, 'get_task', args, { conversation_id: first.body.data.conversation_id });
    out('deleted task', outcome(second));
    expect(outcome(second)).toMatchObject({ status: 200 });
  });

  it.each([
    ['get_container', () => ({ container_id: randomUUID() })],
    ['get_member', () => ({ member_id: randomUUID() })],
    ['get_dispute', () => ({ dispute_id: randomUUID() })],
    ['get_milestone', () => ({ milestone_id: randomUUID() })],
  ])('%s with an ID that does not exist', async (tool, args) => {
    const w = await h.world();
    const res = await read(w, tool, args());
    out(tool, outcome(res));
    expect(outcome(res)).toMatchObject({ status: 200 });
  });
});

describe('results larger than the tool limit', () => {
  const h = auditHarness(app);
  const MEMBERS = [100, 200, 300, 450];

  const measure = async (w, tool, args) => {
    h.requests.length = 0;
    h.queue(h.call(tool, args), h.say('Done.'));
    const res = await h.chat(w.tenant, w.admin, 'Show me');
    const result = h.toolResults()[1];
    return { status: res.status, code: res.body.error?.code, message: res.body.error?.message,
      bytes: result === undefined ? null : Buffer.byteLength(JSON.stringify(result)) };
  };

  const family = async (count) => {
    const w = await h.world();
    const people = Array.from({ length: count }, (_, i) => buildMember({ workspace_id: w.ws, user_id: null,
      is_proxy: true, proxy_managed_by: w.me, invite_status: null, display_name: `Relative Number ${i}` }));
    const inserted = await h.db.from('workspace_members').insert(people);
    if (inserted.error) throw new Error(inserted.error.message);
    const big = (await seedContainerWithParticipants(h.db, { workspaceId: w.ws, createdBy: w.me,
      containerOverrides: { name: 'Reunion Levy', enable_money: true, enable_tasks: false },
      participants: people.map((person) => ({ workspace_member_id: person.id })) })).container;
    return { ...w, big };
  };

  // None of these three takes a page or filter argument, so nothing can be narrowed.
  it.each(MEMBERS)('whole-family reads with %i members', async (count) => {
    const w = await family(count);
    const results = {
      get_container_summary: await measure(w, 'get_container_summary', { container_id: w.big.id }),
      get_member_engagement: await measure(w, 'get_member_engagement', {}),
      get_dashboard: await measure(w, 'get_dashboard', {}),
      list_participants: await measure(w, 'list_participants', { container_id: w.big.id }),
    };
    out(`members=${count}`, results);
    expect(Object.entries(results).filter(([, r]) => r.status !== 200).map(([name]) => name)).toEqual([]);
  }, 90000);

  it('a full page of ledger entries with ordinary-length notes', async () => {
    const w = await h.world();
    const rows = Array.from({ length: 100 }, () => buildLedgerEntry({ workspace_id: w.ws, container_id: w.wedding.id,
      contributor_id: w.ada.member.id, recorded_by: w.ada.member.id, note: 'Sent by transfer for the hall. '.repeat(12) }));
    const inserted = await h.db.from('ledger_entries').insert(rows);
    if (inserted.error) throw new Error(inserted.error.message);
    const result = await measure(w, 'list_ledger_entries', { container_id: w.wedding.id, per_page: 100 });
    out('list_ledger_entries per_page=100', result);
    expect(result.status).toBe(200);
  }, 60000);
});

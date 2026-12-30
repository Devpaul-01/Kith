const request = require('supertest');
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');
const { purgeExpiredFailures } = require('../../../src/agent/services/failure-log.service');

describe('voice input and the failure log', () => {
  const app = getTestApp();
  const h = agentHarness(app);
  const { supabaseAdmin } = h;
  let realFetch;
  beforeEach(() => { realFetch = global.fetch; });
  afterEach(() => { global.fetch = realFetch; });

  /** Answers only the transcription call; everything else (the database) stays real. */
  const provider = (status, body) => {
    process.env.GEMINI_API_KEY ||= 'test-key';
    process.env.GEMINI_MODEL ||= 'gemini-test';
    const real = realFetch;
    global.fetch = jest.fn((url, init) => (String(url).includes(':generateContent')
      ? Promise.resolve(new Response(JSON.stringify(body), { status })) : real(url, init)));
  };
  const send = (tenant, type = 'audio/webm') => request(app)
    .post(`/v1/workspaces/${tenant.workspace.id}/agent/transcribe`)
    .set('Authorization', tenant.admin.authHeader).set('Content-Type', type).send(Buffer.from('sound'));
  const failures = async (workspaceId) => (await supabaseAdmin.from('agent_failures')
    .select('*').eq('workspace_id', workspaceId)).data;

  it('transcribes a recording and records nothing', async () => {
    const tenant = await h.seedTenant();
    provider(200, { candidates: [{ content: { parts: [{ text: 'Who has not paid?' }] } }] });
    const res = await send(tenant);
    expect(res.body.data).toEqual({ text: 'Who has not paid?' });
    expect(await failures(tenant.workspace.id)).toEqual([]);
  });

  it('records a provider failure without the audio', async () => {
    const tenant = await h.seedTenant();
    provider(500, {});
    expect((await send(tenant)).status).toBe(502);
    const [row] = await failures(tenant.workspace.id);
    expect(row).toMatchObject({ source: 'transcription', error_code: 'AGENT_TRANSCRIPTION_FAILED', http_status: 502,
      member_id: tenant.admin.member.id, details: expect.objectContaining({ provider_status: 500 }) });
    expect(JSON.stringify(row)).not.toContain(Buffer.from('sound').toString('base64'));
  });

  it('does not record a bad request, and requires membership', async () => {
    const tenant = await h.seedTenant();
    expect((await send(tenant, 'audio/flac')).status).toBe(400);
    expect(await failures(tenant.workspace.id)).toEqual([]);
    const other = await h.seedTenant();
    const res = await request(app).post(`/v1/workspaces/${tenant.workspace.id}/agent/transcribe`)
      .set('Authorization', other.admin.authHeader).set('Content-Type', 'audio/webm').send(Buffer.from('x'));
    expect([403, 404]).toContain(res.status);
  });

  it('refuses a recording over the size limit before calling the model', async () => {
    const tenant = await h.seedTenant();
    provider(200, {});
    const res = await request(app).post(`/v1/workspaces/${tenant.workspace.id}/agent/transcribe`)
      .set('Authorization', tenant.admin.authHeader).set('Content-Type', 'audio/webm')
      .send(Buffer.alloc(3 * 1024 * 1024 + 1));
    expect(res.status).toBe(413);
    expect(global.fetch.mock.calls.filter(([url]) => String(url).includes(':generateContent'))).toEqual([]);
  });

  it('records a failed chat turn without the message', async () => {
    const tenant = await h.seedTenant();
    h.queue(); // The model stand-in answers 500 when it has nothing queued.
    const res = await h.chat(tenant, tenant.admin, 'Remind Ada about the wedding fund');
    expect(res.status).toBeGreaterThanOrEqual(500);
    const rows = await failures(tenant.workspace.id);
    expect(rows).toEqual([expect.objectContaining({ source: 'chat', http_status: res.status, error_code: res.body.error.code,
      member_id: tenant.admin.member.id })]);
    expect(JSON.stringify(rows)).not.toContain('wedding');
  });

  it('records why an approved card could not be confirmed, and not an expected refusal', async () => {
    const tenant = await h.seedTenant();
    const card = async (title) => (await h.propose(tenant,
      { tool: 'create_milestone', args: { title, milestone_date: '2026-03-01' } })).body.data.proposal;

    const declined = await card('Reunion');
    await h.decide(tenant, tenant.admin, declined.id, 'reject').expect(200);
    await h.decide(tenant, tenant.admin, declined.id, 'approve').expect(409);
    expect(await failures(tenant.workspace.id)).toEqual([]);

    const { create } = require('../../../src/services/reviewed/milestones');
    const broken = jest.spyOn(create, 'apply').mockRejectedValue(new Error('connection reset'));
    const open = await card('Anniversary');
    await h.decide(tenant, tenant.admin, open.id).expect(409);
    broken.mockRestore();

    expect(await failures(tenant.workspace.id)).toEqual([expect.objectContaining({
      source: 'card', tool: 'create_milestone', error_code: 'AGENT_PROPOSAL_INDETERMINATE', proposal_id: open.id,
      details: expect.objectContaining({ cause: { code: 'Error', message: 'Error: connection reset' } }),
    })]);
  });

  it('purges failures past retention and keeps newer ones', async () => {
    const tenant = await h.seedTenant();
    const row = (days) => ({ source: 'chat', error_code: `AGE_${days}`, workspace_id: tenant.workspace.id,
      created_at: new Date(Date.now() - days * 86400000).toISOString() });
    expect((await supabaseAdmin.from('agent_failures').insert([row(91), row(89)])).error).toBeNull();
    await purgeExpiredFailures({ days: 90 });
    expect((await failures(tenant.workspace.id)).map((f) => f.error_code)).toEqual(['AGE_89']);
  });
});

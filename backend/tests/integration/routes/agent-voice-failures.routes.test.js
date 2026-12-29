const request = require('supertest');
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');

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
});

// Saved cards come back from a jsonb column, which does not keep object key order.
const request = require('supertest');
const { getTestApp } = require('../../helpers/testApp');
const { agentHarness } = require('../../helpers/agentActions');

describe('reloading a conversation that holds a reviewed action card', () => {
  const app = getTestApp();
  const h = agentHarness(app);

  it('keeps an announcement card readable', async () => {
    const tenant = await h.seedTenant();
    const res = await h.propose(tenant, { tool: 'announce_to_workspace', args: { title: 'Meeting', body: 'Saturday at 10.' } });
    const page = await request(app)
      .get(`/v1/workspaces/${tenant.workspace.id}/agent/conversations/${res.body.data.conversation_id}`)
      .set('Authorization', tenant.admin.authHeader);
    expect(page.status).toBe(200);
    expect(page.body.data.messages.find((m) => m.proposal).proposal_status.status).toBe('pending');
  });
});

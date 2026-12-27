jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/services/dashboard.service', () => ({ getOverdueSummaryData: jest.fn() }));
jest.mock('../../../src/config/supabase', () => ({ supabaseAdmin: { from: jest.fn() } }));
const { supabaseAdmin } = require('../../../src/config/supabase');
const dashboard = require('../../../src/services/dashboard.service');
const { getAvailableTools, executeReadTool } = require('../../../src/agent/services/tool-registry.service');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const context = (role = 'admin') => ({ userId: '33333333-3333-4333-8333-333333333333', requestId: 'r',
  workspace: { id: WORKSPACE, baseCurrency: 'NGN' },
  member: { id: '22222222-2222-4222-8222-222222222222', role, workspaceId: WORKSPACE, isActive: true } });

function tables(rows) {
  const filters = [];
  supabaseAdmin.from.mockImplementation((table) => {
    const response = rows[table] ?? { data: [], count: 0 };
    const query = new Proxy({}, { get: (_t, name) => (name === 'then'
      ? (resolve) => resolve({ error: null, ...response })
      : (...args) => { filters.push([table, name, ...args]); return query; }) });
    return query;
  });
  return filters;
}

describe('P-01: get_attention_items', () => {
  beforeEach(() => dashboard.getOverdueSummaryData.mockResolvedValue({ overdue_count: 0, overdue: [] }));

  it('is offered to admins only', async () => {
    expect(getAvailableTools(context('member')).map((tool) => tool.name)).not.toContain('get_attention_items');
    await expect(executeReadTool({ name: 'get_attention_items', args: {}, context: context('member') }))
      .rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('returns exact counts with named items, all scoped to the workspace', async () => {
    const filters = tables({
      containers: { data: [{ id: 'c1', name: 'Wedding' }] },
      workspace_members: { data: [{ id: 'm1', display_name: 'Ada' }] },
      ledger_entries: { count: 12, data: [{ id: 'e1', container_id: 'c1', contributor_id: 'm1', base_amount: 5000, status: 'proof_uploaded' }] },
    });
    const result = await executeReadTool({ name: 'get_attention_items', args: {}, context: context() });
    expect(result.payments_awaiting_confirmation).toMatchObject({ count: 12,
      items: [{ entry_id: 'e1', container: 'Wedding', member: 'Ada', amount: 5000, proof_uploaded: true }] });
    expect(result.open_disputes.count).toBe(0);
    for (const table of ['containers', 'ledger_entries', 'disputes', 'workspace_members']) {
      expect(filters).toContainEqual([table, 'eq', 'workspace_id', WORKSPACE]);
    }
    expect(filters).toContainEqual(['container_tasks', 'in', 'container_id', ['c1']]);
  });

  it('fails rather than reporting nothing when a read fails', async () => {
    tables({ disputes: { data: null, error: { message: 'down' } } });
    await expect(executeReadTool({ name: 'get_attention_items', args: {}, context: context() }))
      .rejects.toMatchObject({ code: 'AGENT_TOOL_FAILED' });
  });
});

describe('P-02: drafting guidance', () => {
  const { buildProposalPrompt } = require('../../../src/agent/services/read-loop.service');

  it('tells the assistant to draft in chat from real facts and send only when asked', () => {
    const prompt = buildProposalPrompt(new Set(['announce_to_workspace']));
    expect(prompt).toContain('Do not call announce_to_workspace for a draft');
    expect(prompt).toContain('fixed wording');
    expect(buildProposalPrompt(new Set())).not.toContain('Drafting:');
  });
});

// A-03: independent reads run together, and results keep the order the model asked in.
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));

const dashboardService = require('../../../src/services/dashboard.service');
const { runReadTurn } = require('../../../src/agent/services/read-loop.service');

const context = {
  userId: '11111111-1111-4111-8111-111111111111',
  member: { id: '22222222-2222-4222-8222-222222222222', role: 'admin', displayName: 'Ada', isProxy: false, isActive: true,
    workspaceId: '33333333-3333-4333-8333-333333333333' },
  workspace: { id: '33333333-3333-4333-8333-333333333333', name: 'Family', baseCurrency: 'NGN' },
};

it('starts both reads before either finishes, and answers them in order', async () => {
  const finished = [];
  let releaseFirst;
  // The first read can only finish once the second has started.
  dashboardService.getDashboardData.mockImplementation(async () => {
    await new Promise((resolve) => { releaseFirst = resolve; });
    finished.push('dashboard');
    return { workspace_summary: { member_count: 2 } };
  });
  dashboardService.getOverdueSummaryData.mockImplementation(async () => {
    finished.push('overdue');
    releaseFirst();
    return { overdue_count: 0, overdue: [] };
  });
  const provider = { chat: jest.fn()
    .mockResolvedValueOnce({ toolCalls: [{ id: 'a', name: 'get_dashboard', arguments: '{}' },
      { id: 'b', name: 'get_overdue_summary', arguments: '{}' }] })
    .mockResolvedValueOnce({ text: 'Done.' }) };

  await runReadTurn({ data: { message: 'How are we doing?' }, context, provider });

  expect(finished).toEqual(['overdue', 'dashboard']);
  const results = provider.chat.mock.calls[1][0].messages.filter((m) => m.role === 'tool').slice(-2);
  expect(results.map((m) => m.tool_call_id)).toEqual(['a', 'b']);
});

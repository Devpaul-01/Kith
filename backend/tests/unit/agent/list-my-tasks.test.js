jest.mock('../../../src/services/task.service', () => ({ listAssignedTasks: jest.fn() }));
jest.mock('../../../src/services/search.service', () => ({ findMembers: jest.fn(), findContainers: jest.fn() }));
jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));

const taskService = require('../../../src/services/task.service');
const { getAvailableTools, executeReadTool } = require('../../../src/agent/services/tool-registry.service');

const MEMBER_ID = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_MEMBER_ID = '55555555-5555-4555-8555-555555555555';
const context = (role = 'member') => ({
  userId: '11111111-1111-4111-8111-111111111111',
  member: { id: MEMBER_ID, role, isActive: true, workspaceId: WORKSPACE_ID },
  workspace: { id: WORKSPACE_ID },
});
const row = { id: '66666666-6666-4666-8666-666666666666', container_id: '44444444-4444-4444-8444-444444444444',
  container_name: 'Wedding', title: 'Book venue', status: 'pending', due_date: '2026-12-24' };
const run = (args, role) => executeReadTool({ name: 'list_my_tasks', args, context: context(role) });

beforeEach(() => taskService.listAssignedTasks.mockReset().mockResolvedValue({ tasks: [row], count: 1 }));

describe('list_my_tasks', () => {
  it('is a tier-1 read offered to members and admins', () => {
    for (const role of ['member', 'admin']) {
      expect(getAvailableTools(context(role)).find((tool) => tool.name === 'list_my_tasks')).toMatchObject({ tier: 1, minRole: 'member' });
    }
  });

  it('returns the caller\'s tasks across containers in one call, scoped by the server-side identity', async () => {
    const result = await run({});
    expect(result).toEqual({ tasks: [row], pagination: { page: 1, per_page: 20, total: 1, total_pages: 1, next_page: null } });
    expect(taskService.listAssignedTasks).toHaveBeenCalledTimes(1);
    expect(taskService.listAssignedTasks).toHaveBeenCalledWith({
      workspaceId: WORKSPACE_ID, assigneeId: MEMBER_ID, statusFilter: undefined, dueBefore: undefined,
      pagination: { page: 1, perPage: 20, offset: 0 },
    });
  });

  it('forwards the status and due-date filters and continues through pages', async () => {
    taskService.listAssignedTasks.mockResolvedValue({ tasks: [row], count: 45 });
    const result = await run({ status: 'overdue', due_before: '2026-12-31', page: 2, per_page: 20 });
    expect(taskService.listAssignedTasks).toHaveBeenCalledWith(expect.objectContaining({
      statusFilter: 'overdue', dueBefore: '2026-12-31', pagination: { page: 2, perPage: 20, offset: 20 },
    }));
    expect(result.pagination).toMatchObject({ total: 45, total_pages: 3, next_page: 3 });
  });

  it('lets a member name only themselves, and never someone else', async () => {
    await expect(run({ assigned_to: OTHER_MEMBER_ID }, 'member')).rejects.toMatchObject({ statusCode: 403 });
    expect(taskService.listAssignedTasks).not.toHaveBeenCalled();
    await run({ assigned_to: MEMBER_ID }, 'member');
    expect(taskService.listAssignedTasks).toHaveBeenCalledWith(expect.objectContaining({ assigneeId: MEMBER_ID }));
  });

  it('lets an admin read another member\'s tasks, still inside the admin\'s own workspace', async () => {
    await run({ assigned_to: OTHER_MEMBER_ID }, 'admin');
    expect(taskService.listAssignedTasks).toHaveBeenCalledWith(expect.objectContaining({ assigneeId: OTHER_MEMBER_ID, workspaceId: WORKSPACE_ID }));
  });

  it.each([
    [{ due_before: '2026-02-30' }], [{ due_before: 'tomorrow' }], [{ due_before: '2026-12-31T00:00:00Z' }],
    [{ status: 'done' }], [{ assigned_to: 'not-a-uuid' }], [{ per_page: 101 }], [{ page: 0 }],
    [{ workspace_id: WORKSPACE_ID }], [{ member_id: OTHER_MEMBER_ID }], [{ container_id: WORKSPACE_ID }],
  ])('rejects invalid or unrecognized arguments %j without querying', async (args) => {
    await expect(run(args)).rejects.toMatchObject({ statusCode: 400 });
    expect(taskService.listAssignedTasks).not.toHaveBeenCalled();
  });
});

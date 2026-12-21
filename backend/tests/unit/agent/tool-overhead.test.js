const { getAvailableTools } = require('../../../src/agent/services/tool-registry.service');
const { definitions: proposalDefinitions } = require('../../../src/agent/services/proposal-registry.service');
const { selectTargetDefinition } = require('../../../src/agent/validators/target-resolution.validator');
const { serializeToolDefinitions } = require('../../../src/agent/providers/tool-definitions');

// The tools every model call carries before any selection: reads, the writes that need no
// selection, and select_target. Measured at 36.5 KB (admin) and 22.6 KB (member) before C-02, 29.6 KB / 18.5 KB after it,
// and 30.9 KB / 20.0 KB once list_my_tasks (T-01) and get_contribution_report (T-02) were added.
// New tools raise the budget deliberately and visibly; it should not creep up unnoticed.
const ALWAYS_OFFERED_WRITES = ['mark_all_notifications_read', 'update_my_profile', 'create_container', 'create_member'];

function baseline(role) {
  const context = {
    userId: '11111111-1111-4111-8111-111111111111',
    member: { id: '22222222-2222-4222-8222-222222222222', role, isActive: true, workspaceId: '33333333-3333-4333-8333-333333333333' },
    workspace: { id: '33333333-3333-4333-8333-333333333333' },
  };
  const reads = getAvailableTools(context).filter((tool) => tool.tier === 0 || tool.tier === 1);
  const writes = proposalDefinitions.filter((definition) => ALWAYS_OFFERED_WRITES.includes(definition.name)
    && (definition.minRole === 'member' || role === 'admin'));
  const tools = [...reads, ...writes, selectTargetDefinition]
    .map(({ name, description, parameterSchema }) => ({ name, description, parameterSchema }));
  return { tools, bytes: Buffer.byteLength(JSON.stringify(serializeToolDefinitions(tools)), 'utf8') };
}

describe('fixed per-call tool overhead', () => {
  it('keeps the member baseline within its byte budget', () => {
    expect(baseline('member').bytes).toBeLessThanOrEqual(21 * 1024);
  });

  it('keeps the admin baseline within its byte budget', () => {
    expect(baseline('admin').bytes).toBeLessThanOrEqual(32 * 1024);
  });

  it('offers the same tools, in the same order, to every member of a role', () => {
    // A stable list is what lets a provider-side prompt cache apply, if one is configured.
    const other = (role, id) => getAvailableTools({
      userId: id, member: { id, role, isActive: true, workspaceId: 'w-2' }, workspace: { id: 'w-2' },
    }).map((tool) => tool.name);
    const first = getAvailableTools({
      userId: 'u-1', member: { id: 'm-1', role: 'admin', isActive: true, workspaceId: 'w-1' }, workspace: { id: 'w-1' },
    }).map((tool) => tool.name);
    expect(other('admin', 'm-9')).toEqual(first);
    expect(other('member', 'm-9')).not.toEqual(first);
  });

  it('keeps every description to a single focused paragraph', () => {
    for (const tool of baseline('admin').tools) {
      expect(tool.description.length).toBeLessThanOrEqual(1700);
    }
  });
});

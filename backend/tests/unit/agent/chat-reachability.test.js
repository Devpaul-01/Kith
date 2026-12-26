const { definitions } = require('../../../src/agent/services/proposal-registry.service');
const { TARGET_PURPOSES } = require('../../../src/agent/validators/target-resolution.validator');

// Offered to the model on every turn without choosing a target first (see buildProposalSupport in chat.service).
const ALWAYS_OFFERED = ['mark_all_notifications_read', 'update_my_profile', 'create_container', 'create_member',
  'create_milestone', 'announce_to_workspace'];
const names = definitions.map((definition) => definition.name);

describe('write tools reachable from chat', () => {
  it('has a chat path for every write tool: always offered, or a select_target purpose', () => {
    expect(names.filter((name) => !ALWAYS_OFFERED.includes(name) && !TARGET_PURPOSES.includes(name))).toEqual([]);
  });

  it('has no select_target purpose that is not a write tool', () => {
    expect(TARGET_PURPOSES.filter((purpose) => !names.includes(purpose))).toEqual([]);
  });

  it('has no always offered tool that does not exist', () => {
    expect(ALWAYS_OFFERED.filter((name) => !names.includes(name))).toEqual([]);
  });

  it('never lists a purpose twice', () => {
    expect(new Set(TARGET_PURPOSES).size).toBe(TARGET_PURPOSES.length);
  });
});

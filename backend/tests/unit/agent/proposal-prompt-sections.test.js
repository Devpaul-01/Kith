jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));

const { PROPOSAL_PROMPT_SECTIONS, buildProposalPrompt } = require('../../../src/agent/services/read-loop.service');
const { definitions } = require('../../../src/agent/services/proposal-registry.service');

const names = definitions.map((definition) => definition.name);
const keys = PROPOSAL_PROMPT_SECTIONS.map(([tool]) => tool).filter((tool) => tool !== null);

describe('proposal prompt sections', () => {
  it('has a section for every proposal tool', () => {
    expect(names.filter((name) => !keys.includes(name))).toEqual([]);
  });

  it('has no section whose key is not a proposal tool', () => {
    expect(keys.filter((key) => !names.includes(key))).toEqual([]);
  });

  it('has exactly one section per proposal tool', () => {
    expect(keys.length).toBe(new Set(keys).size);
  });

  it('keeps single and batch participant guidance in separate sections', () => {
    const single = buildProposalPrompt(new Set(['add_participants']));
    const batch = buildProposalPrompt(new Set(['add_participants_batch']));
    expect(single).toContain('call add_participants with only explicitly requested');
    expect(single).not.toContain('call add_participants_batch with one participants entry');
    expect(batch).toContain('call add_participants_batch with one participants entry');
    expect(batch).not.toContain('call add_participants with only explicitly requested');
  });
});

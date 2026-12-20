jest.mock('../../../src/services/dashboard.service', () => ({ getDashboardData: jest.fn(), getOverdueSummaryData: jest.fn() }));
jest.mock('../../../src/services/search.service', () => ({ findMembers: jest.fn(), findContainers: jest.fn() }));

const searchService = require('../../../src/services/search.service');
const dashboardService = require('../../../src/services/dashboard.service');
const { compactTurnsForReplay, STUB_RESULT } = require('../../../src/agent/services/history-replay.service');
const { runReadTurnWithHistory } = require('../../../src/agent/services/read-loop.service');
const { historySchema } = require('../../../src/agent/validators/conversation.validator');
const { READ_TURN_LIMITS } = require('../../../src/agent/validators/read-turn.validator');

const envelope = (data) => JSON.stringify({ kind: 'untrusted_tool_result', data });
const call = (id, name, args = {}) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const calls = (...list) => ({ role: 'assistant', content: null, tool_calls: list });
const result = (id, data) => ({ role: 'tool', tool_call_id: id, content: envelope(data) });
const big = (bytes) => ({ rows: 'x'.repeat(bytes) });

/** A completed turn: bootstrap context, one lookup with a large result, and the final answer. */
function readTurn(n, { bytes = 20000, question = `Question ${n}` } = {}) {
  return [
    { role: 'user', content: question },
    calls(call(`ctx_${n}`, 'get_my_context')), result(`ctx_${n}`, { member_id: 'm', selected_task: { id: 'STALE-SELECTION' } }),
    calls(call(`find_${n}`, 'find_member', { query: 'Ada' })), result(`find_${n}`, big(bytes)),
    { role: 'assistant', content: `Answer ${n}: Ada owes 5000.` },
  ];
}
const proposalTurn = () => [
  { role: 'user', content: 'Add a task' },
  calls(call('ctx_p', 'get_my_context')), result('ctx_p', { member_id: 'm' }),
  calls(call('prop_1', 'create_task', { title: 'Book venue' })), result('prop_1', { status: 'proposed', proposal: { id: 'p1' } }),
  { role: 'assistant', content: 'Approve the card to add it.' },
];
const KEEP = new Set(['create_task', 'select_target']);
const bytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8');

describe('compactTurnsForReplay', () => {
  it('keeps what the user said and what the assistant answered, and drops the per-turn context read', () => {
    const [oldest] = compactTurnsForReplay([readTurn(1), readTurn(2)], { keepFull: KEEP });
    expect(oldest[0]).toEqual({ role: 'user', content: 'Question 1' });
    expect(oldest.at(-1)).toEqual({ role: 'assistant', content: 'Answer 1: Ada owes 5000.' });
    expect(JSON.stringify(oldest)).not.toContain('get_my_context');
    expect(JSON.stringify(oldest)).not.toContain('STALE-SELECTION');
  });

  it('keeps the lookups that were made but omits their results', () => {
    const [oldest] = compactTurnsForReplay([readTurn(1, { bytes: 30000 }), readTurn(2)], { keepFull: KEEP });
    expect(oldest.map((message) => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    expect(oldest[1].tool_calls[0].function).toEqual({ name: 'find_member', arguments: '{"query":"Ada"}' });
    expect(oldest[2]).toEqual({ role: 'tool', tool_call_id: 'find_1', content: STUB_RESULT });
    expect(JSON.parse(STUB_RESULT)).toEqual({ kind: 'untrusted_tool_result', data: 'omitted' });
    expect(bytes(oldest)).toBeLessThan(1000);
  });

  it('keeps proposal and target-selection exchanges whole, since receipts and follow-ups refer to them', () => {
    const [oldest] = compactTurnsForReplay([proposalTurn(), readTurn(2)], { keepFull: KEEP });
    expect(oldest.some((message) => message.tool_call_id === 'prop_1' && message.content === envelope({ status: 'proposed', proposal: { id: 'p1' } }))).toBe(true);
    expect(oldest.some((message) => message.tool_calls?.[0]?.function.name === 'create_task')).toBe(true);
  });

  it('leaves the most recent turn exactly as saved so a direct follow-up still sees its results', () => {
    const turns = [readTurn(1), readTurn(2)];
    const out = compactTurnsForReplay(turns, { keepFull: KEEP });
    expect(out.at(-1)).toEqual(turns.at(-1));
  });

  it('never changes the saved turns', () => {
    const turns = [readTurn(1), proposalTurn(), readTurn(3)];
    const before = JSON.parse(JSON.stringify(turns));
    compactTurnsForReplay(turns, { keepFull: KEEP });
    expect(turns).toEqual(before);
  });

  it('keeps every remaining tool result paired with the call before it, including parallel calls', () => {
    const parallel = [
      { role: 'user', content: 'Compare Ada and Tola' },
      calls(call('ctx', 'get_my_context')), result('ctx', {}),
      calls(call('a', 'find_member', { query: 'Ada' }), call('b', 'find_member', { query: 'Tola' })), result('a', big(100)), result('b', big(100)),
      { role: 'assistant', content: 'Both found.' },
    ];
    const [out] = compactTurnsForReplay([parallel, readTurn(2)], { keepFull: KEEP });
    const pending = new Set();
    for (const message of out) {
      for (const c of message.tool_calls ?? []) pending.add(c.id);
      if (message.role === 'tool') { expect(pending.delete(message.tool_call_id)).toBe(true); }
    }
    expect(pending.size).toBe(0);
  });

  it('handles no history and a single turn', () => {
    expect(compactTurnsForReplay([], { keepFull: KEEP })).toEqual([]);
    expect(compactTurnsForReplay([readTurn(1)], { keepFull: KEEP })).toEqual([readTurn(1)]);
  });
});

describe('replay in the agent loop', () => {
  const context = {
    userId: '11111111-1111-4111-8111-111111111111',
    member: { id: '22222222-2222-4222-8222-222222222222', role: 'member', displayName: 'Adaeze', isProxy: false, isActive: true, workspaceId: '33333333-3333-4333-8333-333333333333' },
    workspace: { id: '33333333-3333-4333-8333-333333333333', name: 'Family', baseCurrency: 'NGN' },
  };
  const provider = (...replies) => { const chat = jest.fn(); replies.forEach((reply) => chat.mockResolvedValueOnce(reply)); return { chat }; };

  beforeEach(() => {
    dashboardService.getDashboardData.mockReset().mockResolvedValue({ workspace_summary: { member_count: 2 } });
    searchService.findMembers.mockReset();
  });

  it('sends older turns without their tool results, but saves every turn in full', async () => {
    const history = [readTurn(1, { bytes: 30000 }), readTurn(2, { bytes: 30000 }), readTurn(3, { bytes: 30000 })];
    const model = provider({ text: 'Same for Tola? Done.' });
    const { history: saved } = await runReadTurnWithHistory({ data: { message: 'Do the same for Tola' }, context, provider: model, history });

    const sent = model.chat.mock.calls[0][0].messages;
    const sentText = JSON.stringify(sent);
    expect(sentText).toContain('Answer 1: Ada owes 5000.');
    expect(sentText).toContain('Answer 2: Ada owes 5000.');
    // Turns 1 and 2 are compacted; turn 3 (the latest) is replayed whole.
    expect(sent.filter((m) => m.role === 'tool' && m.content.length > 20000)).toHaveLength(1);
    expect(Buffer.byteLength(sentText, 'utf8')).toBeLessThan(60000);

    expect(saved).toHaveLength(4);
    expect(saved.slice(0, 3).map((turn) => turn.find((m) => m.tool_call_id?.startsWith('history_')
      && m.content.length > 20000))).toHaveLength(3);
    expect(historySchema.safeParse(saved).success).toBe(true);
  });

  it('hands the receipt loader complete turns, including ones compacted for the model', async () => {
    const loadActionReceipts = jest.fn().mockResolvedValue([]);
    const history = [proposalTurn(), readTurn(2, { bytes: 5000 }), readTurn(3, { bytes: 5000 })];
    const model = provider({ text: 'No.' });
    const admin = { ...context, member: { ...context.member, role: 'admin' } };
    await runReadTurnWithHistory({ data: { message: 'Anything new?' }, context: admin, provider: model, history, loadActionReceipts });

    const given = loadActionReceipts.mock.calls[0][0].history;
    expect(given).toHaveLength(3);
    // Turn 2 is compacted for the model (no results, no context read) ...
    const sent = model.chat.mock.calls[0][0].messages;
    expect(sent.filter((m) => m.role === 'tool' && m.content.length > 1000)).toHaveLength(1); // only the latest earlier turn's result
    const sentText = JSON.stringify(sent);
    expect(sentText.match(/STALE-SELECTION/g)).toHaveLength(1); // only the latest earlier turn keeps its context read
    expect(sent.some((m) => m.role === 'tool' && m.content.includes('"proposal"'))).toBe(true); // the proposal exchange stays whole
    // ... but the loader still receives it, and the proposal turn, whole.
    expect(JSON.stringify(given[1])).toContain('x'.repeat(100));
    expect(JSON.stringify(given[1])).toContain('get_my_context');
    expect(given[0].some((m) => m.role === 'tool' && m.content.includes('"proposal"'))).toBe(true);
  });

  it('keeps the saved conversation within its size limit even though the replay is much smaller', async () => {
    // Three valid turns of about 60 KB each, then a turn that reads another 40 KB: 220 KB of
    // raw history would not fit the saved-conversation limit, so the oldest turn must be dropped.
    const history = [readTurn(1, { bytes: 60000 }), readTurn(2, { bytes: 60000 }), readTurn(3, { bytes: 60000 })];
    expect(bytes(history)).toBeLessThanOrEqual(READ_TURN_LIMITS.conversationBytes);
    dashboardService.getDashboardData.mockResolvedValue({ note: 'y'.repeat(40000) });
    const model = provider({ toolCalls: [{ id: 'dash', name: 'get_dashboard', arguments: '{}' }] }, { text: 'Here it is.' });
    const { history: saved } = await runReadTurnWithHistory({ data: { message: 'Show the dashboard' }, context, provider: model, history });
    expect(bytes(saved)).toBeLessThanOrEqual(READ_TURN_LIMITS.conversationBytes);
    expect(historySchema.safeParse(saved).success).toBe(true);
    expect(saved.at(-1)[0]).toEqual({ role: 'user', content: 'Show the dashboard' });
    expect(saved.length).toBeLessThan(4);
  });
});

import { describe, expect, it } from 'vitest';
import { SELECTED_FIELDS, describeTurnProblem } from '@/constants/agent';
import { createSseParser, type SseFrame } from '@/lib/sse';
import { buildChatRequest, parseAgentEvent } from '@/services/agentStream.service';
import { savedRows, unsavedTurn } from '@/components/assistant/mergeTurn';
import { selectionRequestSchema, type ConversationPage, type DisplayMessage, type LocalTurn } from '@/types/agent';
import { done, failure, started, step } from '../fixtures/agent/events';
import { frame } from '../helpers/sse';

function parse(chunks: string[]) {
  const frames: SseFrame[] = [];
  const parser = createSseParser((f) => frames.push(f));
  chunks.forEach((c) => parser.push(c));
  return frames;
}

describe('SSE parser', () => {
  const text = frame('text_delta', { delta: 'Naira ₦ é 😀', modelCall: 1 }) + frame('ping', {});

  it('gives the same frames wherever the text is split', () => {
    const whole = parse([text]);
    expect(whole.map((f) => f.event)).toEqual(['text_delta', 'ping']);
    for (let at = 0; at <= text.length; at += 1) expect(parse([text.slice(0, at), text.slice(at)])).toEqual(whole);
  });

  it('keeps a multi-byte character split across byte chunks', () => {
    const bytes = new TextEncoder().encode(text);
    for (let at = 1; at < bytes.length; at += 1) {
      const decoder = new TextDecoder();
      expect(parse([decoder.decode(bytes.slice(0, at), { stream: true }), decoder.decode(bytes.slice(at), { stream: true })]))
        .toEqual(parse([text]));
    }
  });

  it.each(['\r\n', '\r'])('accepts %j line endings', (newline) => {
    expect(parse([`event: ping${newline}data: {}${newline}${newline}x`])).toEqual([{ event: 'ping', data: '{}' }]);
  });

  it('ignores comments, joins data lines and drops an unfinished frame', () => {
    expect(parse([': keep-alive\n\ndata: a\ndata: b\n\nevent: done\ndata: {"half"'])).toEqual([{ event: 'message', data: 'a\nb' }]);
  });
});

describe('stream events', () => {
  const read = (event: string, data: unknown) => parseAgentEvent({ event, data: JSON.stringify(data) });

  it('parses every server event and ignores extra fields', () => {
    expect(read('turn_started', { ...started('abc'), extra: 1 })?.type).toBe('turn_started');
    expect(read('step', step('1', 'started'))?.type).toBe('step');
    expect(read('text_delta', { delta: 'a', modelCall: 1 })?.type).toBe('text_delta');
    expect(read('text_reset', { modelCall: 1 })?.type).toBe('text_reset');
    expect(read('ping', {})?.type).toBe('ping');
    expect(read('done', done())?.type).toBe('done');
    expect(read('error', failure('AGENT_STEP_LIMIT'))?.type).toBe('error');
  });

  it('ignores unknown events and rejects a known one with fields missing', () => {
    expect(read('something_new', {})).toBeNull();
    expect(read('toString', {})).toBeNull();
    expect(() => read('done', { data: { text: 'x' } })).toThrow();
  });
});

describe('chat request', () => {
  const base = { message: 'Hi', conversationId: null, clientTurnId: 'c1' };

  it('always states the conversation and never sends a viewed container', () => {
    expect(buildChatRequest(base)).toEqual({ message: 'Hi', conversation_id: null, client_turn_id: 'c1' });
  });

  it('adds only an allowlisted selection, verbatim', () => {
    const payload = { task_id: 't', container_id: 'c' };
    const body = buildChatRequest({ ...base, selection: { field: 'selected_task', payload, title: 'x', subtitle: null } });
    expect(Object.keys(body).filter((k) => k.startsWith('selected_'))).toEqual(['selected_task']);
    expect(body.selected_task).toBe(payload);
    for (const field of ['viewed_container_id', 'selected_unknown']) {
      expect(buildChatRequest({ ...base, selection: { field, payload: 'x', title: 'x', subtitle: null } })).not.toHaveProperty(field);
    }
    expect(SELECTED_FIELDS).toHaveLength(38);
  });
});

describe('selection payloads', () => {
  const base = { message: 'Hi', conversationId: null, clientTurnId: 'c1' };
  const request = (selection: unknown) => ({
    purpose: 'add_group_members', selected_field: 'selected_group_members', status: 'single_match', query: 'cousins',
    candidates: [{ selection, title: 'Add Ada to Cousins', subtitle: null }], has_more: false,
  });

  it.each([
    ['an id list', { group_id: 'g', member_ids: ['m1', 'm2'] }],
    ['an index', { container_id: 'c', entry_id: 'e', proof_index: 1 }],
    ['an empty record', {}],
  ])('parses a picker with %s and sends it back verbatim', (_label, payload) => {
    expect(selectionRequestSchema.safeParse(request(payload)).success).toBe(true);
    const body = buildChatRequest({ ...base, selection: { field: 'selected_group_members', payload, title: 'x', subtitle: null } });
    expect(body.selected_group_members).toBe(payload);
  });
});

const turn = (over: Partial<LocalTurn> = {}): LocalTurn => ({
  clientTurnId: 'c1', workspaceId: 'w', requestedConversationId: 'k', conversationId: 'k', turnId: 't1',
  message: 'Hi', status: 'failed', steps: [], drafts: {}, startedAt: 0, ...over,
});

describe('problem copy', () => {
  it('never tells the user they lack permission for an in-stream failure', () => {
    for (const code of ['FORBIDDEN', 'VALIDATION_FAILED', 'INTERNAL_ERROR']) {
      expect(describeTurnProblem(turn({ error: { code, message: '' } })))
        .toEqual({ message: "The assistant couldn't complete that. Try rephrasing.", action: 'edit' });
    }
  });

  it('explains a choice the server rejected before replying', () => {
    const selection = { field: 'selected_task', payload: 'x', title: 'x', subtitle: null };
    expect(describeTurnProblem(turn({ selection, error: { code: 'NOT_FOUND', message: '', preStream: true } })).message)
      .toBe('That item changed. Ask again to see current options.');
  });

  it('falls back for a code it does not know', () => {
    expect(describeTurnProblem(turn({ error: { code: 'NEW_CODE', message: '' } })).action).toBe('retry');
  });
});

describe('merging saved and local rows', () => {
  const row = (turnId: string, role: 'user' | 'assistant', id = `${turnId}:${role}`): DisplayMessage =>
    ({ id, turn_id: turnId, role, text: id, created_at: new Date().toISOString() });
  const page = (messages: DisplayMessage[]) => ({ messages }) as ConversationPage;

  it('orders older pages first and never repeats a turn', () => {
    const rows = savedRows({ pageParams: [], pages: [
      page([row('t2', 'user'), row('t2', 'assistant')]),
      page([row('t1', 'user'), row('t1', 'assistant'), row('t2', 'user', 'again')]),
    ] });
    expect(rows.map((r) => `${r.turn_id}:${r.role}`)).toEqual(['t1:user', 't1:assistant', 't2:user', 't2:assistant']);
  });

  it('drops the local turn once it is saved', () => {
    expect(unsavedTurn([row('t1', 'user')], turn())).toBeNull();
    expect(unsavedTurn([row('t0', 'user')], turn())).not.toBeNull();
    expect(unsavedTurn([], turn({ turnId: null }))).not.toBeNull();
  });
});

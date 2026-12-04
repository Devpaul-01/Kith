// Shapes copied from the backend's stream (chat.controller.js, utils/event-stream.js)
// and its proposal payloads.
import type { Proposal } from '@/types/agent';

export const CONVERSATION = '11111111-1111-4111-8111-111111111111';
export const TURN = '22222222-2222-4222-8222-222222222222';
export const PROPOSAL_ID = '33333333-3333-4333-8333-333333333333';

export const started = (clientTurnId: string, replayed = false) =>
  ({ conversation_id: CONVERSATION, turn_id: TURN, client_turn_id: clientTurnId, replayed });

export const step = (id: string, status: 'started' | 'completed' | 'failed', label = 'Looking up tasks') =>
  ({ id, status, kind: 'read', label });

export const done = (text = 'You have 2 open tasks.', extra: Record<string, unknown> = {}) =>
  ({ data: { text, modelCalls: 2, toolCalls: 1, conversation_id: CONVERSATION, turn_id: TURN, ...extra } });

export const failure = (code: string, retryAfter?: number) =>
  ({ error: { code, message: 'Server message' }, ...(retryAfter ? { retry_after: retryAfter } : {}) });

export const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  id: PROPOSAL_ID, tool: 'update_task', tier: 2, summary: 'Mark "Tent setup" as completed',
  parameters: { task_id: 'secret-task-id' },
  before: { id: 'secret-task-id', title: 'Tent setup', status: 'in_progress', completion_note: null },
  after: { status: 'completed', completion_note: 'Poles returned' },
  expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  ...over,
});

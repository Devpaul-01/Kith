// Limits, allowlists and copy for the assistant. Keep user-facing text here.
import type { LocalTurn } from '@/types/agent';

export const AGENT_LIMITS = {
  messageChars: 8000,
  counterFrom: 7000,
  titleChars: 80,
  conversationTurns: 300,
  listPageSize: 20,
  messagePageSize: 50,
  watchdogMs: 45_000,
  stillWorkingMs: 20_000,
  workingDelayMs: 600,
  outboundMaxAgeMs: 15 * 60_000,
  busyPollMs: 3000,
  busyPollMaxMs: 10 * 60_000,
} as const;

/** selected_* fields the backend accepts (read-turn.validator.js). */
export const SELECTED_FIELDS = [
  'selected_notification_id', 'selected_contact_id', 'selected_container_id',
  'selected_task', 'selected_task_confirmation', 'selected_task_creation', 'selected_task_reassignment',
  'selected_task_bulk_creation', 'selected_task_status_override', 'selected_task_deletion',
  'selected_participant_addition', 'selected_participant_additions', 'selected_participant_update',
  'selected_participant_target', 'selected_participant_removal',
  'selected_ledger_entry', 'selected_ledger_correction', 'selected_ledger_deletion',
  'selected_ledger_proof', 'selected_ledger_on_behalf',
  'selected_dispute_entry', 'selected_dispute_resolution', 'selected_dispute_note',
  'selected_container_archive', 'selected_container_update', 'selected_container_completion',
  'selected_container_deletion', 'selected_cycle_id', 'selected_cycle_override',
  'selected_member_update', 'selected_member_deletion', 'selected_milestone_deletion',
  'selected_group', 'selected_group_creation', 'selected_group_members', 'selected_group_deletion',
  'selected_invite', 'selected_invite_creation', 'selected_action',
] as const;

export const isSelectedField = (field: string): boolean =>
  (SELECTED_FIELDS as readonly string[]).includes(field);

export const SELECTION_MESSAGE = 'That one.';
export const OUTBOUND_KEY = 'kith.agent.outbound';

/**
 * A starter either sends at once ("send") or opens the composer with the start
 * of a sentence for the person to finish ("draft"), because a write needs
 * details only they have. Every prompt maps to something the assistant can
 * answer or propose today; add one only after checking it works end to end.
 */
export interface StarterPrompt { label: string; text: string; mode: 'send' | 'draft' }

export const STARTER_PROMPTS: readonly StarterPrompt[] = [
  { label: "What's happening in my workspace?", text: "What's happening in my workspace?", mode: 'send' },
  { label: 'How many tasks do I have open or overdue?', text: 'How many tasks do I have open or overdue?', mode: 'send' },
  { label: 'How much have I contributed so far?', text: 'How much have I contributed so far?', mode: 'send' },
  { label: 'Mark all my notifications as read', text: 'Mark all my notifications as read', mode: 'send' },
  { label: 'I paid … for …', text: 'I paid ', mode: 'draft' },
];
export const ADMIN_STARTER_PROMPTS: readonly StarterPrompt[] = [
  { label: 'What needs my attention?', text: 'What needs my attention?', mode: 'send' },
  { label: 'Who is overdue on their contributions?', text: 'Who is overdue on their contributions?', mode: 'send' },
  { label: 'Add a task to …', text: 'Add a task to ', mode: 'draft' },
];

export const EMPTY_COPY = {
  member: 'Ask about your tasks and contributions, or tell me about a payment you made. Nothing changes until you approve it.',
  admin: 'Ask about members, tasks and contributions, or have me record payments and add tasks. Nothing changes until you approve it.',
} as const;

export type ProblemAction = 'retry' | 'edit' | 'reload' | 'none';

interface Copy { message: string; action: ProblemAction }

const busy: Copy = { message: 'The assistant is busy right now. Try again in a moment.', action: 'retry' };
const unfinished: Copy = { message: "The assistant couldn't finish that reply. Try again.", action: 'retry' };
const rephrase: Copy = { message: "The assistant couldn't complete that. Try rephrasing.", action: 'edit' };
const tooBig: Copy = {
  message: 'That request needs too much information. Narrow it down, for example to one container or month.',
  action: 'edit',
};
const tooManySteps: Copy = { message: 'That took too many steps. Try a more specific question.', action: 'edit' };
const unavailable: Copy = { message: 'The assistant is unavailable right now. Try again shortly.', action: 'retry' };
const changed: Copy = { message: 'This conversation changed while replying. Reload it and try again.', action: 'reload' };
const generic: Copy = { message: 'Something went wrong. Try again.', action: 'retry' };

export const TURN_ERROR_COPY: Record<string, Copy> = {
  AGENT_PROVIDER_TIMEOUT: busy,
  AGENT_PROVIDER_UNAVAILABLE: busy,
  AGENT_PROVIDER_RATE_LIMITED: busy,
  AGENT_RESPONSE_TRUNCATED: unfinished,
  AGENT_INVALID_RESPONSE: unfinished,
  AGENT_INVALID_TOOL_RESULT: unfinished,
  AGENT_INVALID_TOOL_CALL: rephrase,
  AGENT_TOOL_FAILED: { message: "Workspace information couldn't be read. Try again.", action: 'retry' },
  AGENT_CONTEXT_LIMIT: tooBig,
  AGENT_TOOL_RESULT_LIMIT: tooBig,
  AGENT_BUDGET_REQUEST_TOO_LARGE: tooBig,
  AGENT_STEP_LIMIT: tooManySteps,
  AGENT_TOOL_LIMIT: tooManySteps,
  AGENT_BUDGET_UNAVAILABLE: unavailable,
  AGENT_USAGE_UNAVAILABLE: unavailable,
  AGENT_CONTEXT_UNAVAILABLE: unavailable,
  AGENT_CONFIGURATION_ERROR: unavailable,
  AGENT_BUDGET_CONFIGURATION: unavailable,
  AGENT_PROVIDER_CONFIGURATION: unavailable,
  AGENT_SELECTION_UNAVAILABLE: { message: "That item couldn't be read right now. Try again.", action: 'retry' },
  AGENT_CONVERSATION_UNAVAILABLE: { message: 'Conversations are unavailable right now. Try again shortly.', action: 'retry' },
  AGENT_CONVERSATION_BUSY: { message: 'A reply is already being written in this conversation.', action: 'retry' },
  AGENT_CONVERSATION_FULL: { message: 'This conversation is full.', action: 'none' },
  AGENT_CONVERSATION_NOT_FOUND: { message: 'That conversation was deleted.', action: 'none' },
  AGENT_CONVERSATION_CONFLICT: changed,
  AGENT_TURN_CONFLICT: changed,
  AGENT_PROPOSAL_STALE: { message: 'This changed since the card was made. Ask again for a new card.', action: 'edit' },
  AGENT_PROPOSAL_EXPIRED: { message: 'Expired. Ask again for a new card.', action: 'edit' },
  AGENT_PROPOSAL_NOT_FOUND: { message: 'That card is no longer available.', action: 'edit' },
  AGENT_PROPOSAL_DECIDED: { message: 'That card was already decided.', action: 'edit' },
  AGENT_PROPOSAL_BUSY: { message: 'That card is still being processed. Try again.', action: 'retry' },
  AGENT_PROPOSAL_INDETERMINATE: {
    message: "We couldn't confirm whether this finished. Check the record in Kith before trying again.",
    action: 'none',
  },
  AGENT_PROPOSAL_UNAVAILABLE: { message: 'Approval cards are unavailable right now. Try again shortly.', action: 'retry' },
  AGENT_PROPOSAL_CONFIRMATION_REQUIRED: { message: 'Approve the card before confirming it.', action: 'none' },
  // Voice input shows the server's message; these keep the list of codes complete.
  AGENT_TRANSCRIPTION_UNAVAILABLE: { message: 'Voice input is not set up.', action: 'none' },
  AGENT_TRANSCRIPTION_BUSY: { message: 'Voice input is busy. Try again shortly, or type your message.', action: 'retry' },
  AGENT_TRANSCRIPTION_FAILED: { message: "The recording couldn't be transcribed. Try again.", action: 'retry' },
  // Never reaches the client: the server closes the stream after a disconnect.
  AGENT_REQUEST_CANCELLED: generic,
  AGENT_STREAM_MALFORMED: { message: 'Something went wrong showing this reply. Retry to try again.', action: 'retry' },
  NETWORK_ERROR: { message: "You're offline or the connection dropped.", action: 'retry' },
  RATE_LIMITED: { message: "You're sending messages quickly. Try again shortly.", action: 'retry' },
};

/** A chosen candidate the server rejected before opening the stream. */
const SELECTION_CHANGED = ['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION', 'AGENT_PROPOSAL_STALE'];
export const isSelectionRejected = (turn: LocalTurn): boolean =>
  Boolean(turn.selection && turn.error?.preStream && SELECTION_CHANGED.includes(turn.error.code));

export function formatWait(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.ceil(seconds))}s`;
  if (seconds < 3600) { const minutes = Math.ceil(seconds / 60); return `about ${minutes} minute${minutes === 1 ? '' : 's'}`; }
  const hours = Math.round(seconds / 3600);
  return `about ${hours} hour${hours === 1 ? '' : 's'}`;
}

/** "at 1:00 AM" today, "tomorrow at …", or "on 1 Jan at …" for a monthly window, in the viewer's time. */
export function formatResetTime(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return 'soon';
  const clock = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (at.toDateString() === now.toDateString()) return `at ${clock}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${clock}`;
  return `on ${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${clock}`;
}

/** Copy for the three allowance denials; null for any other code. */
export function allowanceMessage(code: string, retryAfter?: number): string | null {
  const resets = retryAfter ? ` It resets in ${formatWait(retryAfter)}.` : '';
  if (code === 'AGENT_BUDGET_EXHAUSTED') return `Your workspace has used today's assistant allowance.${resets}`;
  if (code === 'AGENT_BUDGET_MEMBER_EXHAUSTED') return `You've used your share of today's workspace assistant allowance.${resets}`;
  if (code === 'AGENT_BUDGET_CAPACITY') return `The assistant is at capacity right now.${retryAfter ? ` Try again in ${formatWait(retryAfter)}.` : ' Please try again later.'}`;
  return null;
}

export function describeTurnProblem(turn: LocalTurn): Copy {
  if (turn.status === 'stopped') return { message: "Stopped. This message wasn't saved.", action: 'retry' };
  if (turn.status === 'interrupted') {
    return turn.recovered
      ? { message: 'Your last message may not have been sent.', action: 'retry' }
      : { message: 'The reply was interrupted.', action: 'retry' };
  }
  const error = turn.error;
  if (!error) return generic;
  if (isSelectionRejected(turn)) return { message: 'That item changed. Ask again to see current options.', action: 'none' };
  const allowance = allowanceMessage(error.code, error.retryAfter);
  if (allowance) return { message: allowance, action: 'retry' };
  // These are about the model's work once the stream is open, never the user's permissions.
  if (!error.preStream && ['VALIDATION_FAILED', 'FORBIDDEN', 'INTERNAL_ERROR'].includes(error.code)) return rephrase;
  if (error.preStream && error.code === 'VALIDATION_FAILED') return { ...generic, action: 'edit' };
  return TURN_ERROR_COPY[error.code] ?? generic;
}

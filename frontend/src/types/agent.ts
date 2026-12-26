// Wire types for the assistant API, with zod schemas for the streamed events.
// Schemas are not strict: unknown fields are ignored so the server can add them.
import { z } from 'zod';

export const proposalSchema = z.object({
  id: z.string(),
  tool: z.string(),
  tier: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  summary: z.string(),
  parameters: z.record(z.unknown()),
  before: z.record(z.unknown()),
  after: z.record(z.unknown()),
  expires_at: z.string(),
  secondary_confirmation: z.object({ method: z.literal('typed'), phrase: z.literal('confirm') }).optional(),
});

// IDs, null, a small index, or a list of IDs (members chosen together).
const selectionValueSchema = z.union([z.string(), z.null(), z.number(), z.array(z.string())]);
export const selectionPayloadSchema = z.union([z.string(), z.record(selectionValueSchema)]);

export const candidateSchema = z.object({
  selection: selectionPayloadSchema,
  title: z.string(),
  subtitle: z.string().nullable(),
});

export const selectionRequestSchema = z.object({
  purpose: z.string(),
  selected_field: z.string(),
  status: z.string(),
  query: z.string().nullable(),
  candidates: z.array(candidateSchema).min(1),
  has_more: z.boolean(),
});

export const turnResultSchema = z.object({
  text: z.string(),
  modelCalls: z.number().optional(),
  toolCalls: z.number().optional(),
  conversation_id: z.string(),
  turn_id: z.string(),
  proposal: proposalSchema.optional(),
  selection_request: selectionRequestSchema.optional(),
  replayed: z.boolean().optional(),
});

export const eventSchemas = {
  turn_started: z.object({
    conversation_id: z.string(),
    turn_id: z.string(),
    client_turn_id: z.string(),
    replayed: z.boolean(),
  }),
  step: z.object({
    id: z.string(),
    status: z.enum(['started', 'completed', 'failed']),
    kind: z.string(),
    label: z.string(),
  }),
  text_delta: z.object({ delta: z.string(), modelCall: z.number() }),
  text_reset: z.object({ modelCall: z.number() }),
  ping: z.object({}),
  done: z.object({ data: turnResultSchema }),
  error: z.object({
    error: z.object({ code: z.string(), message: z.string() }),
    retry_after: z.number().optional(),
  }),
} as const;

export type AgentEventName = keyof typeof eventSchemas;
export type AgentEvent = {
  [K in AgentEventName]: { type: K; data: z.infer<(typeof eventSchemas)[K]> };
}[AgentEventName];

export type Proposal = z.infer<typeof proposalSchema>;
export type SelectionCandidate = z.infer<typeof candidateSchema>;
export type SelectionPayload = z.infer<typeof selectionPayloadSchema>;
export type SelectionRequest = z.infer<typeof selectionRequestSchema>;
export type TurnResult = z.infer<typeof turnResultSchema>;

export type ProposalStatusName =
  | 'pending' | 'expired' | 'approval_pending' | 'awaiting_confirmation'
  | 'confirmation_pending' | 'indeterminate' | 'audit_pending' | 'executed'
  | 'rejection_pending' | 'rejected' | 'failed' | 'unavailable';

export interface ProposalStatus {
  proposal_id: string;
  tool?: string;
  status: ProposalStatusName;
  expires_at?: string;
  checked_at?: string;
  result?: unknown;
}

export interface ProposalDecision {
  proposal_id: string;
  status: 'executed' | 'awaiting_confirmation' | 'rejected';
  result?: unknown;
  confirmation_token?: string;
  expires_at?: string;
  /** Delivered only in the first execution response (an invite or public link); never stored or re-sent. */
  one_time?: { invite_url?: string; public_url?: string; expires_at?: string; shown_once: true };
}

export interface ConversationSummary {
  id: string;
  title: string;
  turn_count: number;
  created_at: string;
  updated_at: string;
  last_message_at: string;
}

export interface DisplaySelection {
  field: string;
  title: string;
  subtitle: string | null;
}

export interface DisplayMessage {
  id: string;
  turn_id: string;
  role: 'user' | 'assistant';
  text: string;
  created_at: string;
  selection?: DisplaySelection;
  proposal?: Proposal;
  proposal_status?: ProposalStatus | null;
  selection_request?: SelectionRequest;
}

export interface ConversationPage {
  conversation: ConversationSummary & { busy: boolean };
  messages: DisplayMessage[];
  next_cursor: string | null;
}

export interface ConversationList {
  conversations: ConversationSummary[];
  next_cursor: string | null;
}

export interface TurnSelection {
  field: string;
  payload: SelectionPayload;
  title: string;
  subtitle: string | null;
}

export type ChatRequest = {
  message: string;
  conversation_id: string | null;
  client_turn_id: string;
} & Record<string, unknown>;

export type TurnStatus = 'sending' | 'working' | 'done' | 'failed' | 'stopped' | 'interrupted';

export interface TurnStep {
  id: string;
  kind: string;
  label: string;
  status: 'started' | 'completed' | 'failed';
}

export interface TurnError {
  code: string;
  message: string;
  retryAfter?: number;
  requestId?: string;
  /** True when the server answered with JSON before any stream opened. */
  preStream?: boolean;
}

export interface LocalTurn {
  clientTurnId: string;
  workspaceId: string;
  /** What this turn was sent with; null means "start a conversation". */
  requestedConversationId: string | null;
  /** Reported by turn_started. A failed first turn is deleted on the server. */
  conversationId: string | null;
  turnId: string | null;
  message: string;
  selection?: TurnSelection;
  status: TurnStatus;
  steps: TurnStep[];
  drafts: Record<number, string>;
  error?: TurnError;
  /** Restored after a page refresh: the send may or may not have reached the server. */
  recovered?: boolean;
  startedAt: number;
}

/** GET /agent/usage. Percentages only; `members` is present for admins alone. */
export type AgentUsage =
  | { available: false }
  | {
      available: true;
      resets_at: string;
      workspace: { used_pct: number };
      you: { used_pct: number; share_pct: number };
      members?: { member_id: string; display_name: string; used_pct: number; share_used_pct: number }[];
    };

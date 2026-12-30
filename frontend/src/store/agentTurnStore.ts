// The assistant's in-flight turn. It lives outside React so a reply keeps
// streaming while the user switches conversations or visits another page.
// Saved messages belong to TanStack Query; this holds only what is not saved yet.
import type { InfiniteData } from '@tanstack/react-query';
import { create } from 'zustand';
import { AGENT_LIMITS } from '@/constants/agent';
import { KEYS } from '@/constants/queryKeys';
import { clearOutbound, readOutbound, writeOutbound } from '@/lib/agentOutbound';
import { queryClient } from '@/lib/queryClient';
import { agentService } from '@/services/agent.service';
import {
  AgentRequestError, AgentStreamMalformed, buildChatRequest, streamChat,
} from '@/services/agentStream.service';
import { useWorkspaceStore } from '@/store/workspaceStore';
import type {
  AgentEvent, ConversationPage, DisplayMessage, LocalTurn, TurnError, TurnResult, TurnSelection, TurnStep,
} from '@/types/agent';

export const NEW_CONVERSATION = 'new';
export const conversationKey = (conversationId: string | null | undefined) => conversationId ?? NEW_CONVERSATION;

export interface Settled {
  sequence: number;
  requestedConversationId: string | null;
  conversationId: string;
  replyPreview: string;
}

export interface Cooldown { until: number; code: string }

interface SendInput {
  workspaceId: string;
  conversationId: string | null;
  message: string;
  selection?: TurnSelection;
  /** The message did not come from the composer, so leave what is typed there. */
  keepDraft?: boolean;
}

interface AgentTurnState {
  /** At most one turn in flight per tab. */
  live: LocalTurn | null;
  /** The last turn per conversation that did not finish, keyed by conversationKey(). */
  problems: Record<string, LocalTurn | undefined>;
  /** Composer text per conversation. */
  drafts: Record<string, string>;
  /** Steps of finished turns, by turn id. The server does not save them. */
  stepHistory: Record<string, TurnStep[] | undefined>;
  settled: Settled | null;
  cooldown: Cooldown | null;
  send(input: SendInput): Promise<void>;
  retry(key: string): Promise<void>;
  stop(): void;
  discard(key: string): void;
  /** Put an unsaved message back into the composer. */
  edit(key: string): void;
  setDraft(key: string, text: string): void;
  recover(workspaceId: string): void;
  reset(): void;
}

type ConversationData = InfiniteData<ConversationPage, number | undefined>;

let controller: AbortController | null = null;
let timers: ReturnType<typeof setTimeout>[] = [];
let sequence = 0;

const later = (ms: number, fn: () => void) => { timers.push(setTimeout(fn, ms)); };

/** Mirrors the server's first-message title until the saved one arrives. */
export function deriveTitle(message: string): string {
  const text = message.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const chars = [...text];
  const max = AGENT_LIMITS.titleChars;
  if (chars.length === 0) return 'New conversation';
  if (chars.length <= max) return text;
  const cut = chars.slice(0, max - 1).join('');
  const space = cut.lastIndexOf(' ');
  return `${(space >= max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function settledRows(turn: LocalTurn, result: TurnResult): DisplayMessage[] {
  const at = new Date().toISOString();
  const { selection } = turn;
  return [
    {
      id: `local:${turn.clientTurnId}:u`, turn_id: result.turn_id, role: 'user', text: turn.message, created_at: at,
      ...(selection ? { selection: { field: selection.field, title: selection.title, subtitle: selection.subtitle } } : {}),
    },
    {
      id: `local:${turn.clientTurnId}:a`, turn_id: result.turn_id, role: 'assistant', text: result.text, created_at: at,
      ...(result.proposal ? { proposal: result.proposal, proposal_status: null } : {}),
      ...(result.selection_request ? { selection_request: result.selection_request } : {}),
    },
  ];
}

function cacheSettledTurn(turn: LocalTurn, result: TurnResult) {
  const w = turn.workspaceId;
  const id = result.conversation_id;
  const rows = settledRows(turn, result);
  queryClient.setQueryData<ConversationData>(KEYS.agentConversation(w, id), (old) => {
    if (!old) {
      // An existing conversation that is not cached is simply fetched when next opened.
      if (turn.requestedConversationId !== null) return old;
      const at = rows[0].created_at;
      return {
        pageParams: [undefined],
        pages: [{
          conversation: {
            id, title: deriveTitle(turn.message), turn_count: 1, busy: false,
            created_at: at, updated_at: at, last_message_at: at,
          },
          messages: rows,
          next_cursor: null,
        }],
      };
    }
    if (old.pages.some((page) => page.messages.some((m) => m.turn_id === result.turn_id))) return old;
    const [newest, ...older] = old.pages;
    return { ...old, pages: [{ ...newest, messages: [...newest.messages, ...rows] }, ...older] };
  });
  // A replayed card may already have been decided, so its status is fetched.
  if (result.proposal && !result.replayed) {
    queryClient.setQueryData(KEYS.agentProposal(w, result.proposal.id), {
      proposal_id: result.proposal.id, tool: result.proposal.tool, status: 'pending',
      expires_at: result.proposal.expires_at,
    });
  }
}

const WAITS_FOR_RESET = ['AGENT_BUDGET_EXHAUSTED', 'AGENT_BUDGET_MEMBER_EXHAUSTED', 'AGENT_BUDGET_CAPACITY'];

function refreshConversation(workspaceId: string, conversationId: string | null) {
  void queryClient.invalidateQueries({ queryKey: KEYS.agentUsage(workspaceId), exact: true });
  void queryClient.invalidateQueries({ queryKey: KEYS.agentConversations(workspaceId), exact: true });
  if (conversationId) {
    void queryClient.invalidateQueries({ queryKey: KEYS.agentConversation(workspaceId, conversationId), exact: true });
  }
}

export const useAgentTurnStore = create<AgentTurnState>()((set, get) => {
  const without = (problems: AgentTurnState['problems'], key: string) => {
    const next = { ...problems };
    delete next[key];
    return next;
  };

  /** A stopped or interrupted turn may still have been saved; if so, drop the problem quietly. */
  async function reconcile(turn: LocalTurn) {
    const key = conversationKey(turn.requestedConversationId);
    const { conversationId, turnId, workspaceId } = turn;
    if (!conversationId || !turnId) { refreshConversation(workspaceId, turn.requestedConversationId); return; }
    try {
      const page = await agentService.getConversation(workspaceId, conversationId);
      const saved = page.messages.find((m) => m.turn_id === turnId && m.role === 'assistant');
      if (saved && get().problems[key]?.clientTurnId === turn.clientTurnId) {
        clearOutbound(turn.clientTurnId);
        set((s) => ({
          problems: without(s.problems, key),
          settled: {
            sequence: ++sequence, requestedConversationId: turn.requestedConversationId,
            conversationId, replyPreview: saved.text,
          },
        }));
      }
    } catch { /* a failed first turn leaves no conversation behind */ }
    refreshConversation(workspaceId, conversationId);
  }

  async function run(turn: LocalTurn) {
    const own = new AbortController();
    controller = own;
    const key = conversationKey(turn.requestedConversationId);
    const record = {
      workspaceId: turn.workspaceId, conversationId: turn.requestedConversationId,
      startedConversationId: null as string | null, turnId: null as string | null,
      clientTurnId: turn.clientTurnId, message: turn.message, selection: turn.selection, at: Date.now(),
    };
    writeOutbound(record);
    set((s) => ({ live: turn, problems: without(s.problems, key) }));

    const current = () => controller === own && get().live?.clientTurnId === turn.clientTurnId;
    const patch = (change: (live: LocalTurn) => Partial<LocalTurn>) => {
      set((s) => (s.live ? { live: { ...s.live, ...change(s.live) } } : s));
    };

    // Text deltas are applied at most once per animation frame.
    let pending: Record<number, string> = {};
    let frame: number | null = null;
    const flush = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      const batch = pending;
      pending = {};
      if (Object.keys(batch).length === 0 || !current()) return;
      patch((live) => {
        const drafts = { ...live.drafts };
        for (const [call, text] of Object.entries(batch)) drafts[Number(call)] = (drafts[Number(call)] ?? '') + text;
        return { drafts };
      });
    };

    let requestId: string | undefined;

    const fail = (status: 'failed' | 'interrupted', error: TurnError) => {
      flush();
      const live = get().live as LocalTurn;
      // An unanswered send may have reached the server: keep its record for a refresh.
      if (status === 'failed' && error.code !== 'NETWORK_ERROR') clearOutbound(turn.clientTurnId);
      const waits = (error.code === 'RATE_LIMITED' || WAITS_FOR_RESET.includes(error.code)) && error.retryAfter;
      const problem: LocalTurn = { ...live, status, error };
      controller = null;
      set((s) => ({
        live: null,
        problems: { ...s.problems, [key]: problem },
        cooldown: waits ? { until: Date.now() + (error.retryAfter as number) * 1000, code: error.code } : s.cooldown,
      }));
      if (status === 'interrupted') later(2000, () => void reconcile(problem));
      else refreshConversation(turn.workspaceId, turn.requestedConversationId);
    };

    const onEvent = (event: AgentEvent) => {
      if (!current()) return;
      switch (event.type) {
        case 'turn_started': {
          if (event.data.client_turn_id.toLowerCase() !== turn.clientTurnId.toLowerCase()) {
            throw new AgentStreamMalformed(requestId);
          }
          const { conversation_id, turn_id } = event.data;
          writeOutbound({ ...record, startedConversationId: conversation_id, turnId: turn_id });
          patch(() => ({ conversationId: conversation_id, turnId: turn_id, status: 'working' }));
          break;
        }
        case 'step': {
          flush();
          const step: TurnStep = event.data;
          patch((live) => ({
            steps: live.steps.some((s) => s.id === step.id)
              ? live.steps.map((s) => (s.id === step.id ? step : s))
              : [...live.steps, step],
          }));
          break;
        }
        case 'text_delta': {
          pending[event.data.modelCall] = (pending[event.data.modelCall] ?? '') + event.data.delta;
          if (frame === null) frame = requestAnimationFrame(() => { frame = null; flush(); });
          break;
        }
        case 'text_reset': {
          delete pending[event.data.modelCall];
          flush();
          patch((live) => {
            const drafts = { ...live.drafts };
            delete drafts[event.data.modelCall];
            return { drafts };
          });
          break;
        }
        case 'done': {
          flush();
          const live = get().live as LocalTurn;
          const result = event.data.data;
          cacheSettledTurn(live, result);
          clearOutbound(turn.clientTurnId);
          controller = null;
          set((s) => ({
            live: null,
            problems: without(s.problems, key),
            stepHistory: live.steps.length ? { ...s.stepHistory, [result.turn_id]: live.steps } : s.stepHistory,
            settled: {
              sequence: ++sequence, requestedConversationId: turn.requestedConversationId,
              conversationId: result.conversation_id, replyPreview: result.text,
            },
          }));
          refreshConversation(turn.workspaceId, result.conversation_id);
          break;
        }
        case 'error':
          fail('failed', {
            code: event.data.error.code, message: event.data.error.message,
            retryAfter: event.data.retry_after, requestId,
          });
          break;
        case 'ping':
          break;
      }
    };

    try {
      await streamChat({
        workspaceId: turn.workspaceId,
        body: buildChatRequest({
          message: turn.message, conversationId: turn.requestedConversationId,
          clientTurnId: turn.clientTurnId, selection: turn.selection,
        }),
        signal: own.signal,
        onOpen: (id) => { requestId = id; },
        onEvent,
      });
    } catch (error) {
      // stop() and reset() have already dealt with the turn.
      if (!current()) return;
      if (error instanceof AgentRequestError) {
        fail('failed', {
          code: error.code, message: error.message, retryAfter: error.retryAfter,
          requestId: error.requestId, preStream: true,
        });
      } else if (error instanceof AgentStreamMalformed) {
        console.warn('Assistant reply could not be read', { requestId });
        fail('failed', { code: 'AGENT_STREAM_MALFORMED', message: error.message, requestId });
      } else if (error instanceof TypeError && get().live?.status === 'sending') {
        fail('failed', { code: 'NETWORK_ERROR', message: 'The connection dropped.', preStream: true });
      } else {
        fail('interrupted', { code: 'STREAM_INTERRUPTED', message: 'The reply was interrupted.', requestId });
      }
    }
  }

  const initial = {
    live: null, problems: {}, drafts: {}, stepHistory: {}, settled: null, cooldown: null,
  };

  return {
    ...initial,

    async send({ workspaceId, conversationId, message, selection, keepDraft }) {
      const text = message.trim();
      if (get().live || !text || text.length > AGENT_LIMITS.messageChars) return;
      const draftKey = conversationKey(conversationId);
      // A tapped candidate, or an earlier message sent again, leaves the composer alone.
      if (!selection && !keepDraft) get().setDraft(draftKey, '');
      await run({
        clientTurnId: crypto.randomUUID(), workspaceId, requestedConversationId: conversationId,
        conversationId, turnId: null, message: text, selection,
        status: 'sending', steps: [], drafts: {}, startedAt: Date.now(),
      });
    },

    async retry(key) {
      const problem = get().problems[key];
      if (!problem || get().live) return;
      // A conflicting id cannot succeed again; every other retry reuses it.
      const clientTurnId = problem.error?.code === 'AGENT_TURN_CONFLICT' ? crypto.randomUUID() : problem.clientTurnId;
      await run({
        clientTurnId, workspaceId: problem.workspaceId,
        requestedConversationId: problem.requestedConversationId,
        conversationId: problem.requestedConversationId, turnId: null,
        message: problem.message, selection: problem.selection,
        status: 'sending', steps: [], drafts: {}, startedAt: Date.now(),
      });
    },

    stop() {
      const live = get().live;
      if (!live || !controller) return;
      const key = conversationKey(live.requestedConversationId);
      const problem: LocalTurn = { ...live, status: 'stopped' };
      const own = controller;
      controller = null;
      set((s) => ({ live: null, problems: { ...s.problems, [key]: problem } }));
      own.abort();
      clearOutbound(live.clientTurnId);
      later(1500, () => void reconcile(problem));
    },

    discard(key) {
      const problem = get().problems[key];
      if (problem) clearOutbound(problem.clientTurnId);
      set((s) => ({ problems: without(s.problems, key) }));
    },

    edit(key) {
      const problem = get().problems[key];
      if (!problem) return;
      get().setDraft(key, problem.message);
      get().discard(key);
    },

    setDraft(key, text) {
      set((s) => ({ drafts: { ...s.drafts, [key]: text } }));
    },

    recover(workspaceId) {
      const record = readOutbound();
      if (!record || record.workspaceId !== workspaceId || get().live) return;
      const key = conversationKey(record.conversationId);
      if (get().problems[key]) return;
      const turn: LocalTurn = {
        clientTurnId: record.clientTurnId, workspaceId, requestedConversationId: record.conversationId,
        conversationId: record.startedConversationId ?? record.conversationId, turnId: record.turnId,
        message: record.message, selection: record.selection,
        status: 'interrupted', steps: [], drafts: {}, recovered: true, startedAt: record.at,
      };
      set((s) => ({ problems: { ...s.problems, [key]: turn } }));
      if (turn.turnId) void reconcile(turn);
    },

    reset() {
      const own = controller;
      controller = null;
      timers.forEach(clearTimeout);
      timers = [];
      set(initial);
      own?.abort();
      clearOutbound();
    },
  };
});

// A reply belongs to one workspace and is never carried into another.
useWorkspaceStore.subscribe((state, previous) => {
  if (previous.activeWorkspaceId && state.activeWorkspaceId !== previous.activeWorkspaceId) {
    useAgentTurnStore.getState().reset();
  }
});

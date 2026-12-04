// One chat turn over POST + server-sent events. The only code that opens a
// chat stream; components go through agentTurnStore.
import { AGENT_LIMITS, isSelectedField } from '@/constants/agent';
import { createSseParser, type SseFrame } from '@/lib/sse';
import { isSessionExpired, refreshSession } from '@/lib/session';
import { useAuthStore } from '@/store/authStore';
import { eventSchemas, type AgentEvent, type AgentEventName, type ChatRequest, type TurnSelection } from '@/types/agent';

export class AgentRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter?: number;
  readonly requestId?: string;
  constructor(init: { status: number; code: string; message: string; retryAfter?: number; requestId?: string }) {
    super(init.message);
    this.name = 'AgentRequestError';
    this.status = init.status;
    this.code = init.code;
    this.retryAfter = init.retryAfter;
    this.requestId = init.requestId;
  }
}
/** The stream ended, or went silent, without a done or error event. */
export class AgentStreamInterrupted extends Error {}
export class AgentStreamMalformed extends Error {
  constructor(readonly requestId?: string) { super('Malformed assistant event'); }
}

export function buildChatRequest(input: {
  message: string; conversationId: string | null; clientTurnId: string; selection?: TurnSelection;
}): ChatRequest {
  const body: ChatRequest = {
    message: input.message,
    conversation_id: input.conversationId,
    client_turn_id: input.clientTurnId,
  };
  // Only a candidate the server offered in this chat, and only a known field.
  if (input.selection && isSelectedField(input.selection.field)) {
    body[input.selection.field] = input.selection.payload;
  }
  return body;
}

/** Returns null for event types this client does not know; throws on a bad known event. */
export function parseAgentEvent(frame: SseFrame): AgentEvent | null {
  if (!Object.prototype.hasOwnProperty.call(eventSchemas, frame.event)) return null;
  const type = frame.event as AgentEventName;
  const parsed = eventSchemas[type].safeParse(JSON.parse(frame.data));
  if (!parsed.success) throw new Error(`Invalid ${type} event`);
  return { type, data: parsed.data } as AgentEvent;
}

async function requestError(response: Response): Promise<AgentRequestError> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  const retry = Number(response.headers.get('Retry-After'));
  return new AgentRequestError({
    status: response.status,
    code: body?.error?.code ?? 'UNKNOWN',
    message: body?.error?.message ?? 'The request failed.',
    retryAfter: Number.isFinite(retry) && retry > 0 ? retry : undefined,
    requestId: response.headers.get('X-Request-Id') ?? undefined,
  });
}

export async function streamChat(opts: {
  workspaceId: string;
  body: ChatRequest;
  signal: AbortSignal;
  onEvent: (event: AgentEvent) => void;
  onOpen?: (requestId: string | undefined) => void;
}): Promise<void> {
  const apiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';
  const url = `${apiBase}/v1/workspaces/${opts.workspaceId}/agent/chat`;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (opts.signal.aborted) abort();
  opts.signal.addEventListener('abort', abort);

  let silent = false;
  let watchdog: ReturnType<typeof setTimeout> | undefined;
  const feedWatchdog = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => { silent = true; controller.abort(); }, AGENT_LIMITS.watchdogMs);
  };

  const post = () => {
    const token = useAuthStore.getState().session?.access_token;
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(opts.body),
      signal: controller.signal,
      credentials: 'omit',
    });
  };

  try {
    feedWatchdog();
    let response = await post();
    if (response.status === 401) {
      try {
        await refreshSession();
      } catch (error) {
        if (isSessionExpired(error)) (await import('@/lib/logout')).expireSession();
        throw await requestError(response);
      }
      // The same body, so the same client_turn_id.
      response = await post();
    }
    if (!response.ok || !response.headers.get('Content-Type')?.includes('text/event-stream') || !response.body) {
      throw await requestError(response);
    }
    const requestId = response.headers.get('X-Request-Id') ?? undefined;
    opts.onOpen?.(requestId);

    let finished = false;
    const parser = createSseParser((frame) => {
      if (finished) return;
      feedWatchdog();
      let event: AgentEvent | null;
      try { event = parseAgentEvent(frame); } catch { throw new AgentStreamMalformed(requestId); }
      if (!event) return;
      if (event.type === 'done' || event.type === 'error') finished = true;
      opts.onEvent(event);
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    try {
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(decoder.decode(value, { stream: true }));
      }
    } finally {
      reader.cancel().catch(() => {});
    }
    if (!finished) throw new AgentStreamInterrupted();
  } catch (error) {
    if (silent) throw new AgentStreamInterrupted();
    if (opts.signal.aborted) throw new DOMException('Stopped', 'AbortError');
    throw error;
  } finally {
    clearTimeout(watchdog);
    opts.signal.removeEventListener('abort', abort);
  }
}

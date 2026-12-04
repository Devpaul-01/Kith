// Builds the chat endpoint's streamed responses from fixture events.
export const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export function sseResponse(frames: string[], { open = false, signal }: { open?: boolean; signal?: AbortSignal } = {}) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      frames.forEach((text) => controller.enqueue(encoder.encode(text)));
      if (!open) { controller.close(); return; }
      // An open stream ends only when the caller gives up, as a real fetch body does.
      signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
    },
  }), { status: 200, headers: { 'Content-Type': 'text/event-stream', 'X-Request-Id': 'req-1' } });
}

export const jsonResponse = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

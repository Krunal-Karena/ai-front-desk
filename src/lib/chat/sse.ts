import type { ChatEvent } from "./types";

/**
 * Server-Sent Events (SSE): a plain HTTP response that stays open while the server writes
 * text frames to it, one per event:
 *
 *   event: delta
 *   data: {"text":"Hello"}
 *   <blank line>
 *
 * Why SSE and not WebSockets: a chat turn is one request followed by a one-way stream of
 * tokens back, which is exactly what SSE is. It's ordinary HTTP (works with serverless
 * functions, proxies, CORS and auth headers as-is) and needs no extra server. WebSockets
 * are two-way and long-lived, which we don't need and serverless platforms handle poorly.
 */

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  // Every event is new: nothing in between may cache or buffer it.
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
  // Asks nginx-style proxies not to buffer the stream (otherwise tokens arrive in bursts).
  "X-Accel-Buffering": "no",
} as const;

/** One event as an SSE frame. JSON never contains a raw newline, so one `data:` line suffices. */
export function encodeSSE(event: ChatEvent): string {
  const { type, ...data } = event;
  return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

/**
 * Turns the chat's async events into a byte stream for `new Response(...)`.
 * `pull` asks for the next event only when the client is ready for more (backpressure).
 * `cancel` runs when the client disconnects: ending the generator runs its `finally`
 * blocks (e.g. the usage log's "abandoned" row).
 */
export function toSSEStream(events: AsyncIterable<ChatEvent>): ReadableStream<Uint8Array> {
  const iterator = events[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(encodeSSE(value)));
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

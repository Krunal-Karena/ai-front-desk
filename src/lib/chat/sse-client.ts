import { z } from "zod";
import type { ChatEvent } from "./types";

/**
 * Reading POST /api/chat's stream in the browser.
 *
 * The browser's built-in SSE client, EventSource, can only make GET requests without a
 * body, and our chat sends the message in a POST body. So we read the response with
 * fetch() and parse the SSE frames ourselves.
 *
 * The network delivers bytes in arbitrary pieces: one piece can hold half a frame, or
 * three frames and a bit. The parser keeps the unfinished tail in a buffer until the
 * blank line that ends its frame arrives.
 */

const citationSchema = z.object({ n: z.number(), title: z.string(), url: z.string().nullable() });

const stopReasonSchema = z.enum([
  "end_turn",
  "tool_use",
  "max_tokens",
  "refusal",
  "invalid_output",
  "other",
]);

/** The server's events, checked at the boundary like any other input. */
export const chatEventSchema: z.ZodType<ChatEvent> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start"), conversationId: z.string() }),
  z.object({ type: z.literal("sources"), sources: z.array(citationSchema) }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({
    type: z.literal("done"),
    messageId: z.string(),
    citations: z.array(citationSchema),
    stopReason: stopReasonSchema,
  }),
  z.object({ type: z.literal("error"), message: z.string(), retryable: z.boolean() }),
  z.object({
    type: z.literal("tool_status"),
    callId: z.string(),
    label: z.string(),
    state: z.enum(["running", "done", "failed"]),
  }),
  z.object({
    type: z.literal("debug_retrieval"),
    retrieval: z.object({
      minScore: z.number(),
      chunks: z.array(
        z.object({
          n: z.number().nullable(),
          title: z.string(),
          url: z.string().nullable(),
          headingPath: z.array(z.string()),
          content: z.string(),
          score: z.number(),
        }),
      ),
      embeddingTokens: z.number(),
      embeddingCostUsd: z.number(),
      embeddingMs: z.number(),
    }),
  }),
  z.object({
    type: z.literal("debug_usage"),
    usage: z.object({
      requestedModel: z.string(),
      model: z.string(),
      stopReason: stopReasonSchema,
      inputTokens: z.number(),
      outputTokens: z.number(),
      cacheReadTokens: z.number(),
      cacheWriteTokens: z.number(),
      costUsd: z.number().nullable(),
      ttftMs: z.number().nullable(),
      totalMs: z.number(),
      modelCalls: z.number(),
    }),
  }),
  z.object({
    type: z.literal("debug_tool"),
    tool: z.object({
      callId: z.string(),
      name: z.string(),
      input: z.unknown(),
      output: z.unknown(),
      isError: z.boolean(),
      status: z.enum(["ok", "unknown_tool", "invalid_input", "failed"]),
      ms: z.number(),
    }),
  }),
]);

/** One raw frame: its `event:` name and its `data:` lines joined. */
export type SSEFrame = { event: string; data: string };

/**
 * Feed it text as it arrives; it returns the frames completed so far and keeps the rest.
 * Handles "\r\n" line endings and multi-line data, per the SSE format.
 */
export function createSSEParser() {
  let buffer = "";
  // A "\r" at the end of a piece may be the first half of "\r\n": hold it until the next.
  let heldCR = false;
  return function push(text: string): SSEFrame[] {
    let input = (heldCR ? "\r" : "") + text;
    heldCR = input.endsWith("\r");
    if (heldCR) input = input.slice(0, -1);
    buffer += input.replace(/\r\n?/g, "\n");
    const frames: SSEFrame[] = [];
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const raw = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of raw.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        // Lines starting with ":" are comments (keep-alives); other fields aren't used.
      }
      if (data.length) frames.push({ event, data: data.join("\n") });
    }
    return frames;
  };
}

/** Parses and validates one frame; throws if the server sent something unexpected. */
export function toChatEvent(frame: SSEFrame): ChatEvent {
  return chatEventSchema.parse({ type: frame.event, ...JSON.parse(frame.data) });
}

/** The chat events of a fetch() response, as they arrive. */
export async function* readChatEvents(response: Response): AsyncGenerator<ChatEvent> {
  if (!response.body) throw new Error("The response has no body to stream");
  const push = createSSEParser();
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return;
      for (const frame of push(value)) yield toChatEvent(frame);
    }
  } finally {
    reader.releaseLock();
  }
}

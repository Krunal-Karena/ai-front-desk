import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { LLMError, type LLMRequest, type LLMStreamEvent } from "../types";
import { createAnthropicProvider } from "./client";

/**
 * The real Anthropic SDK, pointed at a local server that streams Server-Sent Events like
 * the Messages API. This checks what we send, how the stream is turned into our events,
 * and how errors are classified, without network or an API key.
 */

type Captured = { headers: IncomingHttpHeaders; body: Record<string, unknown> };
type Reply =
  | { kind: "sse"; events: Record<string, unknown>[] }
  | { kind: "error"; status: number; type: string };

let server: Server;
let baseURL: string;
let requests: Captured[];
let reply: Reply;
/** Replies for the next requests, in order; after that, `reply`. */
let queue: Reply[];

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (part) => (raw += String(part)));
    req.on("end", () => {
      requests.push({ headers: req.headers, body: JSON.parse(raw) as Record<string, unknown> });
      const current = queue.shift() ?? reply;
      if (current.kind === "error") {
        res.writeHead(current.status, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: current.type, message: "nope" } }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const event of current.events) {
        res.write(`event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`);
      }
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  requests = [];
  queue = [];
});

// ── SSE builders (the wire format the API streams) ────────────────────────────────────

function start(model = "claude-opus-5-5") {
  return {
    type: "message_start",
    message: {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model,
      content: [],
      stop_reason: null,
      stop_details: null,
      usage: { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: 0 },
    },
  };
}
const blockStart = (index: number, block: Record<string, unknown>) => ({
  type: "content_block_start",
  index,
  content_block: block,
});
const textDelta = (index: number, text: string) => ({
  type: "content_block_delta",
  index,
  delta: { type: "text_delta", text },
});
const jsonDelta = (index: number, partial_json: string) => ({
  type: "content_block_delta",
  index,
  delta: { type: "input_json_delta", partial_json },
});
const blockStop = (index: number) => ({ type: "content_block_stop", index });
const end = (stop_reason: string, usage: Record<string, unknown> = { output_tokens: 80 }) => [
  { type: "message_delta", delta: { stop_reason, stop_details: null }, usage },
  { type: "message_stop" },
];

function textReply(...parts: string[]): Reply {
  return {
    kind: "sse",
    events: [
      start(),
      blockStart(0, { type: "thinking", thinking: "", signature: "" }),
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "sig" },
      },
      blockStop(0),
      blockStart(1, { type: "text", text: "" }),
      ...parts.map((part) => textDelta(1, part)),
      blockStop(1),
      ...end("end_turn"),
    ],
  };
}

// ── Helpers ───────────────────────────────────────────────────────────────────────────

function provider(maxRetries = 0) {
  return createAnthropicProvider({
    apiKey: "sk-ant-test",
    model: "claude-opus-5-5",
    effort: "low",
    baseURL,
    maxRetries,
  });
}

const request: LLMRequest = {
  system: { stable: "You are the front desk.", dynamic: "Sources: ..." },
  messages: [{ role: "user", content: "When are you open?" }],
};

async function collect(events: AsyncIterable<LLMStreamEvent>) {
  const all: LLMStreamEvent[] = [];
  for await (const event of events) all.push(event);
  return all;
}

function done(events: LLMStreamEvent[]) {
  const last = events.at(-1);
  if (last?.type !== "done") throw new Error("stream did not end with done");
  return last.result;
}

// ── Tests ─────────────────────────────────────────────────────────────────────────────

describe("createAnthropicProvider", () => {
  it("sends adaptive thinking, explicit effort, fallbacks and a cached system prefix", async () => {
    reply = textReply("Hi");
    await collect(provider().stream(request));

    const [sent] = requests;
    expect(sent?.headers["anthropic-beta"]).toContain("server-side-fallback-2026-07-01");
    expect(sent?.body).toMatchObject({
      model: "claude-opus-5-5",
      stream: true,
      thinking: { type: "adaptive" },
      output_config: { effort: "low" },
      fallbacks: "default",
      system: [
        { type: "text", text: "You are the front desk.", cache_control: { type: "ephemeral" } },
        { type: "text", text: "Sources: ..." },
      ],
      messages: [{ role: "user", content: "When are you open?" }],
    });
    // Rejected or removed on this model: never sent.
    expect(sent?.body).not.toHaveProperty("temperature");
    expect(sent?.body).not.toHaveProperty("tools");
  });

  it("asks for structured output only when the request has a response schema", async () => {
    reply = textReply('{"ok":true}');
    await collect(provider().stream({ ...request, responseSchema: z.object({ ok: z.boolean() }) }));

    expect(requests[0]?.body).toMatchObject({
      output_config: {
        effort: "low",
        format: { type: "json_schema", schema: { type: "object", required: ["ok"] } },
      },
    });
    expect(done(await collect(provider().stream(request)))).toBeDefined();
    expect(requests[1]?.body.output_config).toEqual({ effort: "low" });
  });

  it("streams text deltas, then a done result with usage, cost and timing", async () => {
    reply = textReply("We open ", "at 9am.");
    const events = await collect(provider().stream(request));

    expect(events.filter((e) => e.type === "text_delta")).toEqual([
      { type: "text_delta", text: "We open " },
      { type: "text_delta", text: "at 9am." },
    ]);
    const result = done(events);
    expect(result).toMatchObject({
      stopReason: "end_turn",
      text: "We open at 9am.",
      toolCalls: [],
      model: "claude-opus-5-5",
      usage: { inputTokens: 1200, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0 },
    });
    // 1200×4 + 80×20 = 6400 per million tokens
    expect(result.usage.costUsd).toBeCloseTo(0.0064, 10);
    expect(result.timing.ttftMs).not.toBeNull();
    expect(result.timing.totalMs).toBeGreaterThanOrEqual(result.timing.ttftMs ?? 0);
    // The thinking block is kept (opaque) so a tool loop can send it back.
    expect(result.message.content[0]).toMatchObject({
      type: "provider",
      data: { type: "thinking", signature: "sig" },
    });
  });

  it("sends strict tools and emits complete tool calls after the stream", async () => {
    reply = {
      kind: "sse",
      events: [
        start(),
        blockStart(0, { type: "text", text: "" }),
        textDelta(0, "Let me check."),
        blockStop(0),
        blockStart(1, { type: "tool_use", id: "toolu_1", name: "check_availability", input: {} }),
        jsonDelta(1, '{"day":'),
        jsonDelta(1, '"monday"}'),
        blockStop(1),
        ...end("tool_use"),
      ],
    };
    const events = await collect(
      provider().stream({
        ...request,
        tools: [
          {
            name: "check_availability",
            description: "Free slots for a day",
            inputSchema: z.object({ day: z.string() }),
          },
        ],
      }),
    );

    expect(requests[0]?.body).toMatchObject({
      tool_choice: { type: "auto" },
      tools: [{ name: "check_availability", strict: true, input_schema: { type: "object" } }],
    });
    const call = {
      type: "tool_call",
      id: "toolu_1",
      name: "check_availability",
      input: { day: "monday" },
    };
    expect(events.slice(-2)).toEqual([
      { type: "tool_call", call },
      expect.objectContaining({ type: "done" }),
    ]);
    expect(done(events)).toMatchObject({ stopReason: "tool_use", toolCalls: [call] });
  });

  it("keeps streaming through a mid-answer fallback and bills both attempts", async () => {
    reply = {
      kind: "sse",
      events: [
        start("claude-opus-5-5"),
        blockStart(0, { type: "text", text: "" }),
        textDelta(0, "Our hours "),
        blockStop(0),
        blockStart(1, {
          type: "fallback",
          from: { model: "claude-opus-5-5" },
          to: { model: "claude-opus-4-8" },
          trigger: { type: "refusal" },
        }),
        blockStop(1),
        blockStart(2, { type: "text", text: "" }),
        textDelta(2, "are 9 to 5."),
        blockStop(2),
        ...end("end_turn", {
          output_tokens: 30,
          iterations: [
            {
              type: "message",
              model: "claude-opus-5-5",
              input_tokens: 1000,
              output_tokens: 10,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_creation: null,
            },
            {
              type: "fallback_message",
              model: "claude-opus-4-8",
              input_tokens: 1000,
              output_tokens: 20,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
              cache_creation: null,
            },
          ],
        }),
      ],
    };
    const events = await collect(provider().stream(request));

    expect(events.filter((e) => e.type !== "done")).toEqual([
      { type: "text_delta", text: "Our hours " },
      { type: "fallback", fromModel: "claude-opus-5-5", toModel: "claude-opus-4-8" },
      { type: "text_delta", text: "are 9 to 5." },
    ]);
    const result = done(events);
    expect(result.text).toBe("Our hours are 9 to 5.");
    expect(result.requestedModel).toBe("claude-opus-5-5");
    expect(result.model).toBe("claude-opus-4-8");
    // Opus 5.5: 1000×4 + 10×20 = 4200; Opus 4.8: 1000×5 + 20×25 = 5500 → 9700 per million
    expect(result.usage.costUsd).toBeCloseTo(0.0097, 10);
  });

  it.each([
    [401, "authentication_error", "auth", false],
    [429, "rate_limit_error", "rate_limit", true],
    [529, "overloaded_error", "overloaded", true],
    [400, "invalid_request_error", "bad_request", false],
  ] as const)("classifies HTTP %i as %s", async (status, type, kind, retryable) => {
    reply = { kind: "error", status, type };
    const error = await collect(provider().stream(request)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LLMError);
    expect(error).toMatchObject({ kind, retryable, status });
  });

  it("lets the SDK retry a temporary failure", async () => {
    queue = [{ kind: "error", status: 529, type: "overloaded_error" }];
    reply = textReply("Back.");
    const events = await collect(provider(1).stream(request));
    expect(requests).toHaveLength(2);
    expect(done(events).text).toBe("Back.");
  });

  it("reports a cancelled request as aborted", async () => {
    reply = textReply("Hi");
    const controller = new AbortController();
    controller.abort();
    const error = await collect(provider().stream({ ...request, signal: controller.signal })).catch(
      (e: unknown) => e,
    );
    expect(error).toMatchObject({ kind: "aborted", retryable: false });
  });
});

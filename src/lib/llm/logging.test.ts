import { describe, expect, it, vi } from "vitest";
import type { NewLLMCall } from "@/lib/db/schema";
import { withUsageLogging } from "./logging";
import { LLMError, type LLMProvider, type LLMResult, type LLMStreamEvent } from "./types";

// The real recorder writes to Postgres; these tests pass their own instead.
vi.mock("@/lib/db/llm-calls", () => ({ recordLLMCall: vi.fn() }));

const result: LLMResult = {
  stopReason: "end_turn",
  providerStopReason: "end_turn",
  message: { role: "assistant", content: [{ type: "text", text: "Hi there" }] },
  text: "Hi there",
  toolCalls: [],
  requestedModel: "model-a",
  model: "model-b",
  usage: {
    inputTokens: 900,
    outputTokens: 40,
    cacheReadTokens: 300,
    cacheWriteTokens: 0,
    costUsd: 0.005,
  },
  timing: { ttftMs: 250, totalMs: 800 },
};

/** A provider that plays back fixed events, optionally failing after them. */
function scripted(events: LLMStreamEvent[], failWith?: Error): LLMProvider {
  return {
    name: "test",
    model: "model-a",
    async *stream() {
      for (const event of events) yield event;
      if (failWith) throw failWith;
    },
  };
}

function recorder() {
  const rows: NewLLMCall[] = [];
  return { rows, record: async (row: NewLLMCall) => void rows.push(row) };
}

const request = { system: { stable: "s" }, messages: [{ role: "user" as const, content: "hi" }] };
const context = { businessId: "biz-1", conversationId: "conv-1" };

describe("withUsageLogging", () => {
  it("passes every event through and logs one row from the done result", async () => {
    const events: LLMStreamEvent[] = [
      { type: "text_delta", text: "Hi " },
      { type: "text_delta", text: "there" },
      { type: "done", result },
    ];
    const { rows, record } = recorder();
    const seen: LLMStreamEvent[] = [];
    for await (const event of withUsageLogging(scripted(events), context, record).stream(request)) {
      seen.push(event);
    }

    expect(seen).toEqual(events);
    expect(rows).toEqual([
      {
        businessId: "biz-1",
        conversationId: "conv-1",
        kind: "chat",
        provider: "test",
        model: "model-a",
        servedModel: "model-b",
        stopReason: "end_turn",
        inputTokens: 900,
        outputTokens: 40,
        cacheReadTokens: 300,
        cacheWriteTokens: 0,
        costUsd: 0.005,
        ttftMs: 250,
        latencyMs: 800,
      },
    ]);
  });

  it("logs a failed call with its error, then rethrows it", async () => {
    const failure = new LLMError("rate_limit", "slow down", { status: 429 });
    const { rows, record } = recorder();
    const stream = withUsageLogging(
      scripted([{ type: "text_delta", text: "Hi" }], failure),
      { businessId: "biz-1" },
      record,
    ).stream(request);

    await expect(async () => {
      for await (const event of stream) void event;
    }).rejects.toBe(failure);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      businessId: "biz-1",
      conversationId: null,
      kind: "chat",
      error: "rate_limit: slow down",
    });
    expect(rows[0]?.ttftMs).toEqual(expect.any(Number)); // text had started
  });

  it("logs a call the caller abandoned mid-stream, with unknown cost", async () => {
    const { rows, record } = recorder();
    const events: LLMStreamEvent[] = [
      { type: "text_delta", text: "Hi" },
      { type: "text_delta", text: " there" },
      { type: "done", result },
    ];
    for await (const event of withUsageLogging(scripted(events), context, record).stream(request)) {
      if (event.type === "text_delta") break; // visitor closed the chat
    }
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ costUsd: null, error: expect.stringMatching(/^abandoned/) });
  });
});

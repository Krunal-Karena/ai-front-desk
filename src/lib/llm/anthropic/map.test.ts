import type {
  BetaContentBlock,
  BetaMessage,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  mapStopReason,
  replayableBlocks,
  toAnthropicMessages,
  toAnthropicOutputFormat,
  toAnthropicSystem,
  toAnthropicTools,
  toAssistantParts,
  toLLMResult,
  usageFromAnthropic,
} from "./map";

// Response fixtures, shaped like the API's JSON. Casts keep them short: only the fields
// our mapping reads are filled in.
const text = (t: string) => ({ type: "text", text: t, citations: null }) as BetaContentBlock;
const thinking = (signature: string) =>
  ({ type: "thinking", thinking: "", signature }) as BetaContentBlock;
const toolUse = (id: string, name = "check_availability", input: unknown = { day: "mon" }) =>
  ({ type: "tool_use", id, name, input }) as BetaContentBlock;
const fallback = (from: string, to: string) =>
  ({
    type: "fallback",
    from: { model: from },
    to: { model: to },
    trigger: { type: "refusal" },
  }) as unknown as BetaContentBlock;

function usage(partial: Partial<BetaUsage> = {}): BetaUsage {
  return {
    input_tokens: 100,
    output_tokens: 20,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    iterations: null,
    ...partial,
  } as BetaUsage;
}

function message(partial: Partial<BetaMessage>): BetaMessage {
  return {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [],
    stop_reason: "end_turn",
    stop_details: null,
    usage: usage(),
    ...partial,
  } as BetaMessage;
}

const timing = { ttftMs: 300, totalMs: 900 };

describe("toAnthropicSystem", () => {
  it("puts the cache breakpoint on the stable block, dynamic text after it", () => {
    expect(toAnthropicSystem({ stable: "rules", dynamic: "sources" })).toEqual([
      { type: "text", text: "rules", cache_control: { type: "ephemeral" } },
      { type: "text", text: "sources" },
    ]);
    expect(toAnthropicSystem({ stable: "rules" })).toHaveLength(1);
  });
});

describe("toAnthropicOutputFormat", () => {
  it("turns a Zod schema into a json_schema output format", () => {
    const format = toAnthropicOutputFormat(
      z.strictObject({ verdict: z.enum(["yes", "no"]), reason: z.string().max(200) }),
    );
    expect(format.type).toBe("json_schema");
    expect(format.schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["verdict", "reason"],
      properties: { verdict: { enum: ["yes", "no"] } },
    });
    expect(JSON.stringify(format.schema)).not.toContain('"maxLength"');
  });
});

describe("toAnthropicTools", () => {
  it("turns a Zod schema into a strict JSON Schema tool", () => {
    const [tool] = toAnthropicTools([
      {
        name: "book",
        description: "Book a slot",
        inputSchema: z.object({
          name: z.string().min(1).describe("Visitor's name"),
          start: z.iso.datetime(),
          notes: z.string().optional(),
        }),
      },
    ]);
    expect(tool?.strict).toBe(true);
    expect(tool?.input_schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["name", "start"],
      properties: { start: { type: "string", format: "date-time" } },
    });
    // Unsupported in strict mode: moved out of the schema (Zod re-checks it server-side).
    expect(JSON.stringify(tool?.input_schema)).not.toContain('"minLength"');
    expect(tool?.input_schema).not.toHaveProperty("$schema");
  });
});

describe("toAnthropicMessages", () => {
  it("maps user, assistant and tool messages", () => {
    const signed = { type: "thinking", thinking: "", signature: "sig" };
    const params = toAnthropicMessages([
      { role: "user", content: "Are you open Monday?" },
      {
        role: "assistant",
        content: [
          { type: "provider", provider: "anthropic", data: signed },
          { type: "text", text: "Let me check." },
          { type: "tool_call", id: "t1", name: "check_availability", input: { day: "mon" } },
          { type: "tool_call", id: "t2", name: "check_availability", input: { day: "tue" } },
        ],
      },
      {
        role: "tool",
        results: [
          { toolCallId: "t1", content: '{"open":true}' },
          { toolCallId: "t2", content: "Calendar unavailable", isError: true },
        ],
      },
    ]);

    expect(params[0]).toEqual({ role: "user", content: "Are you open Monday?" });
    expect(params[1]).toEqual({
      role: "assistant",
      content: [
        signed, // replayed byte-for-byte
        { type: "text", text: "Let me check." },
        { type: "tool_use", id: "t1", name: "check_availability", input: { day: "mon" } },
        { type: "tool_use", id: "t2", name: "check_availability", input: { day: "tue" } },
      ],
    });
    // Both parallel results in ONE user message; the failure flagged, not dropped.
    expect(params[2]).toEqual({
      role: "user",
      content: [
        { type: "tool_result", tool_use_id: "t1", content: '{"open":true}', is_error: false },
        { type: "tool_result", tool_use_id: "t2", content: "Calendar unavailable", is_error: true },
      ],
    });
  });

  it("drops another provider's opaque blocks", () => {
    const [param] = toAnthropicMessages([
      {
        role: "assistant",
        content: [
          { type: "provider", provider: "openai", data: { type: "reasoning" } },
          { type: "text", text: "Hi" },
        ],
      },
    ]);
    expect(param?.content).toEqual([{ type: "text", text: "Hi" }]);
  });
});

describe("replayableBlocks", () => {
  it("leaves a normal response untouched", () => {
    const content = [thinking("a"), text("Hi"), toolUse("t1")];
    expect(replayableBlocks(content)).toBe(content);
  });

  it("drops the declined attempt's thinking and tool calls, keeps its text and the marker", () => {
    const content = [
      thinking("declined"),
      text("Our hours are "),
      toolUse("t-declined"),
      fallback("claude-opus-5-5", "claude-opus-4-8"),
      thinking("fallback"),
      text("9 to 5."),
      toolUse("t-ok"),
    ];
    expect(replayableBlocks(content)).toEqual([
      text("Our hours are "),
      fallback("claude-opus-5-5", "claude-opus-4-8"),
      thinking("fallback"),
      text("9 to 5."),
      toolUse("t-ok"),
    ]);
  });

  it("uses the last fallback block as the boundary", () => {
    const content = [
      fallback("a", "b"),
      thinking("b"),
      toolUse("t-b"),
      fallback("b", "c"),
      text("done"),
    ];
    expect(replayableBlocks(content)).toEqual([
      fallback("a", "b"),
      fallback("b", "c"),
      text("done"),
    ]);
  });
});

describe("toAssistantParts", () => {
  it("keeps text and tool calls typed, everything else opaque", () => {
    expect(toAssistantParts([thinking("s"), text("Hi"), toolUse("t1")])).toEqual([
      { type: "provider", provider: "anthropic", data: thinking("s") },
      { type: "text", text: "Hi" },
      { type: "tool_call", id: "t1", name: "check_availability", input: { day: "mon" } },
    ]);
  });
});

describe("mapStopReason", () => {
  it.each([
    ["end_turn", "end_turn"],
    ["stop_sequence", "end_turn"],
    ["tool_use", "tool_use"],
    ["max_tokens", "max_tokens"],
    ["model_context_window_exceeded", "max_tokens"],
    ["refusal", "refusal"],
    ["schema_enforcement_failed", "invalid_output"],
    ["pause_turn", "other"],
    [null, "other"],
  ] as const)("%s → %s", (reason, expected) => {
    expect(mapStopReason(reason)).toBe(expected);
  });
});

describe("usageFromAnthropic", () => {
  it("prices the top-level usage when there are no iterations", () => {
    const result = usageFromAnthropic(
      usage({ input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 5000 }),
      "claude-opus-5-5",
    );
    expect(result).toMatchObject({ inputTokens: 1000, outputTokens: 100, cacheReadTokens: 5000 });
    // 1000×4 + 100×20 + 5000×0.2 = 7000 per million
    expect(result.costUsd).toBeCloseTo(0.007, 10);
  });

  it("sums every attempt at its own model's price after a fallback", () => {
    const result = usageFromAnthropic(
      usage({
        input_tokens: 1000,
        output_tokens: 100,
        iterations: [
          {
            type: "message",
            model: "claude-opus-5-5",
            input_tokens: 1000,
            output_tokens: 50,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_creation: null,
          },
          {
            type: "fallback_message",
            model: "claude-opus-4-8",
            input_tokens: 1000,
            output_tokens: 100,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            cache_creation: null,
          },
        ],
      }),
      "claude-opus-4-8",
    );
    expect(result).toMatchObject({ inputTokens: 2000, outputTokens: 150 });
    // Opus 5.5: 1000×4 + 50×20 = 5000; Opus 4.8: 1000×5 + 100×25 = 7500 → 12500 per million
    expect(result.costUsd).toBeCloseTo(0.0125, 10);
  });

  it("reports an unknown cost for an unpriced model", () => {
    expect(usageFromAnthropic(usage(), "mystery-model").costUsd).toBeNull();
  });
});

describe("toLLMResult", () => {
  it("returns text, no tool calls, on end_turn", () => {
    const result = toLLMResult(
      message({ content: [thinking("s"), text("We open "), text("at 9.")] }),
      "claude-opus-5-5",
      timing,
    );
    expect(result).toMatchObject({
      stopReason: "end_turn",
      providerStopReason: "end_turn",
      text: "We open at 9.",
      toolCalls: [],
      model: "claude-opus-5-5",
      requestedModel: "claude-opus-5-5",
      timing,
    });
    expect(result.message.content).toHaveLength(3); // thinking kept for replay
  });

  it("returns tool calls only on a clean tool_use stop", () => {
    const content = [text("Checking."), toolUse("t1")];
    expect(
      toLLMResult(message({ content, stop_reason: "tool_use" }), "m", timing).toolCalls,
    ).toEqual([{ type: "tool_call", id: "t1", name: "check_availability", input: { day: "mon" } }]);
    // Cut off at max_tokens: the input may be truncated, so nothing runs.
    expect(
      toLLMResult(message({ content, stop_reason: "max_tokens" }), "m", timing).toolCalls,
    ).toEqual([]);
  });

  it("never runs a declined model's tool call, even when the turn ends normally", () => {
    const result = toLLMResult(
      message({
        // Mid-stream fallback: `model` still names the model that declined.
        model: "claude-opus-5-5",
        content: [
          toolUse("t-declined"),
          fallback("claude-opus-5-5", "claude-opus-4-8"),
          text("Hi"),
        ],
        stop_reason: "end_turn",
      }),
      "claude-opus-5-5",
      timing,
    );
    expect(result.toolCalls).toEqual([]);
    expect(result.message.content.some((p) => p.type === "tool_call")).toBe(false);
    expect(result.model).toBe("claude-opus-4-8");
  });

  it("reports a refusal with its category", () => {
    const result = toLLMResult(
      message({
        content: [],
        stop_reason: "refusal",
        stop_details: { type: "refusal", category: "cyber", explanation: null },
      } as unknown as Partial<BetaMessage>),
      "claude-opus-5-5",
      timing,
    );
    expect(result.stopReason).toBe("refusal");
    expect(result.refusal).toEqual({ category: "cyber" });
  });
});

import type {
  LLMProvider,
  LLMRequest,
  LLMResult,
  LLMStopReason,
  LLMStreamEvent,
  ToolCallPart,
} from "../../src/lib/llm/types";

/** One scripted model reply: text pieces to stream, and optionally tool calls to propose. */
export type FakeReply = {
  pieces?: string[];
  /** Proposed calls; the stop reason defaults to "tool_use" when there are any. */
  toolCalls?: { id: string; name: string; input: unknown }[];
  stopReason?: LLMStopReason;
  failWith?: Error;
};

/**
 * A stand-in LLMProvider: no network, no key. Each call streams the next scripted reply
 * (the last one repeats), then a `done` event with fixed usage. `requests` records what it
 * was asked (a copy of the messages, since the caller keeps appending to its array), so
 * tests can check the prompt and the tool loop.
 *
 * Pass a single reply's fields directly, or `replies` for a multi-call script.
 */
export function fakeLLMProvider(options: FakeReply & { replies?: FakeReply[] } = {}) {
  const requests: LLMRequest[] = [];
  const replies = options.replies ?? [options];
  const provider: LLMProvider = {
    name: "fake",
    model: "fake-model",
    async *stream(request): AsyncGenerator<LLMStreamEvent> {
      requests.push({ ...request, messages: [...request.messages] });
      const reply = replies[Math.min(requests.length, replies.length) - 1]!;
      if (reply.failWith) throw reply.failWith;

      const pieces = reply.pieces ?? (reply.toolCalls ? [] : ["Hello", " there."]);
      for (const text of pieces) yield { type: "text_delta", text };
      const text = pieces.join("");
      const calls: ToolCallPart[] = (reply.toolCalls ?? []).map((call) => ({
        type: "tool_call",
        ...call,
      }));
      const stopReason = reply.stopReason ?? (calls.length ? "tool_use" : "end_turn");
      const toolCalls = stopReason === "tool_use" ? calls : [];
      for (const call of toolCalls) yield { type: "tool_call", call };

      const result: LLMResult = {
        stopReason,
        providerStopReason: stopReason,
        message: {
          role: "assistant",
          content: [...(text ? [{ type: "text" as const, text }] : []), ...calls],
        },
        text,
        toolCalls,
        requestedModel: "fake-model",
        model: "fake-model",
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          costUsd: 0.001,
        },
        timing: { ttftMs: 5, totalMs: 10 },
      };
      yield { type: "done", result };
    },
  };
  return { provider, requests };
}

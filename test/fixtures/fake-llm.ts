import type {
  LLMProvider,
  LLMRequest,
  LLMResult,
  LLMStopReason,
  LLMStreamEvent,
} from "../../src/lib/llm/types";

/**
 * A stand-in LLMProvider: no network, no key. Streams the given text pieces, then a
 * `done` event with fixed usage. `requests` records what it was asked, so tests can check
 * the prompt. `failWith` throws instead of answering.
 */
export function fakeLLMProvider(
  options: { pieces?: string[]; stopReason?: LLMStopReason; failWith?: Error } = {},
) {
  const requests: LLMRequest[] = [];
  const pieces = options.pieces ?? ["Hello", " there."];
  const provider: LLMProvider = {
    name: "fake",
    model: "fake-model",
    async *stream(request): AsyncGenerator<LLMStreamEvent> {
      requests.push(request);
      if (options.failWith) throw options.failWith;
      for (const text of pieces) yield { type: "text_delta", text };
      const text = pieces.join("");
      const result: LLMResult = {
        stopReason: options.stopReason ?? "end_turn",
        providerStopReason: options.stopReason ?? "end_turn",
        message: { role: "assistant", content: text ? [{ type: "text", text }] : [] },
        text,
        toolCalls: [],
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

import "server-only";
import { recordLLMCall, type RecordLLMCall } from "@/lib/db/llm-calls";
import { LLMError, type LLMProvider, type LLMRequest, type LLMStreamEvent } from "./types";

/**
 * Who a call is for. `businessId` must come from a trusted place (owner check or the
 * widget's public key), like every other tenant-scoped write.
 */
export type CallContext = { businessId: string; conversationId?: string | null };

/**
 * Wraps a provider so every chat call is logged to `llm_calls`: model, tokens, cost,
 * time to first token, total time and stop reason; or, if it failed or was cancelled,
 * the error and how long it ran. Adapters stay free of database code, and every adapter
 * (Anthropic now, OpenAI later) gets identical logging.
 *
 * The row is written once the stream is over, so it never delays the visitor's tokens.
 */
export function withUsageLogging(
  provider: LLMProvider,
  context: CallContext,
  record: RecordLLMCall = recordLLMCall,
): LLMProvider {
  async function* stream(request: LLMRequest): AsyncGenerator<LLMStreamEvent> {
    const started = performance.now();
    let ttftMs: number | null = null;
    let finished = false;
    const base = {
      businessId: context.businessId,
      conversationId: context.conversationId ?? null,
      kind: "chat" as const,
      provider: provider.name,
      model: provider.model,
    };

    try {
      for await (const event of provider.stream(request)) {
        if (event.type === "text_delta") ttftMs ??= Math.round(performance.now() - started);
        if (event.type === "done") {
          const { result } = event;
          finished = true;
          await record({
            ...base,
            servedModel: result.model,
            stopReason: result.providerStopReason,
            inputTokens: result.usage.inputTokens,
            outputTokens: result.usage.outputTokens,
            cacheReadTokens: result.usage.cacheReadTokens,
            cacheWriteTokens: result.usage.cacheWriteTokens,
            costUsd: result.usage.costUsd,
            ttftMs: result.timing.ttftMs,
            latencyMs: result.timing.totalMs,
          });
        }
        yield event;
      }
    } catch (error) {
      finished = true;
      await record({
        ...base,
        ttftMs,
        latencyMs: Math.round(performance.now() - started),
        error: describeError(error),
      });
      throw error;
    } finally {
      // The caller stopped reading early (e.g. the visitor closed the chat). Tokens were
      // still generated and billed up to that point, but the provider never told us how
      // many, so we record the call as abandoned with unknown cost.
      if (!finished) {
        await record({
          ...base,
          ttftMs,
          latencyMs: Math.round(performance.now() - started),
          costUsd: null,
          error: "abandoned: the caller stopped reading the stream",
        });
      }
    }
  }

  return { name: provider.name, model: provider.model, stream };
}

function describeError(error: unknown): string {
  if (error instanceof LLMError) return `${error.kind}: ${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

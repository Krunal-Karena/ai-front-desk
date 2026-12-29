import "server-only";
import { recordLLMCall, type RecordLLMCall } from "@/lib/db/llm-calls";
import type { CallContext } from "@/lib/llm/logging";
import type { EmbeddingProvider, EmbeddingResult } from "./types";

/**
 * Wraps an embedding provider so every `embed()` call is logged to `llm_calls`, like chat
 * calls: ingestion (many chunks per call) and retrieval (one question per call). A failed
 * call is logged with its error and how long it ran, then the error is rethrown.
 */
export function withEmbeddingLogging(
  provider: EmbeddingProvider,
  context: CallContext,
  record: RecordLLMCall = recordLLMCall,
): EmbeddingProvider {
  const base = {
    businessId: context.businessId,
    conversationId: context.conversationId ?? null,
    kind: "embedding" as const,
    provider: provider.name,
    model: provider.model,
  };

  async function embed(texts: string[]): Promise<EmbeddingResult> {
    const started = performance.now();
    try {
      const result = await provider.embed(texts);
      await record({
        ...base,
        servedModel: result.usage.model,
        inputTokens: result.usage.inputTokens,
        costUsd: result.usage.costUsd,
        latencyMs: result.usage.latencyMs,
      });
      return result;
    } catch (error) {
      await record({
        ...base,
        latencyMs: Math.round(performance.now() - started),
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
  }

  return { name: provider.name, model: provider.model, dimensions: provider.dimensions, embed };
}

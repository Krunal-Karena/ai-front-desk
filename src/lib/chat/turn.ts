import "server-only";
import { addMessage, listRecentMessages } from "@/lib/db/conversations";
import type { Business } from "@/lib/db/schema";
import { getLLMProvider, LLMError, type LLMProvider, type LLMResult } from "@/lib/llm";
import { withUsageLogging } from "@/lib/llm/logging";
import { retrieve, type RetrieveResult, type RetrievedChunk } from "@/lib/rag/retrieve";
import { extractCitations } from "./citations";
import { CHAT } from "./config";
import { buildChatRequest, groupSources, sourceKey, toCitation, type ChatSource } from "./prompt";
import type { ChatEvent, DebugChunk, DebugRetrieval, DebugUsage } from "./types";

/**
 * One chat turn, end to end (RAG):
 *
 *   load history → save the visitor's message → retrieve → build prompt
 *   → stream the model's answer → save it with its citations
 *
 * It yields ChatEvents as it goes; the API route turns them into SSE frames. Failures
 * become an `error` event (the HTTP status is already 200 once streaming has started).
 *
 * `business` and `conversationId` must already be resolved from trusted input (the
 * widget's public key, a conversation scoped to that business), as the route does.
 */

export type ChatTurnInput = {
  business: Business;
  conversationId: string;
  message: string;
  /** Aborted when the visitor disconnects: stops the model call so we stop paying for it. */
  signal?: AbortSignal;
  /**
   * Adds debug_retrieval / debug_usage events (scores, excerpts, tokens, cost). Only for the
   * business's owner (the route checks): visitors never see scores or costs.
   */
  debug?: boolean;
  now?: Date;
};

export type ChatTurnDeps = {
  llm: () => LLMProvider;
  retrieve: typeof retrieve;
};

const defaultDeps: ChatTurnDeps = { llm: getLLMProvider, retrieve };

/** Shown when the model declined. It never reaches the visitor as an empty bubble. */
export const REFUSAL_REPLY =
  "Sorry, I can't help with that here. For anything else about our services, I'm happy to help, or you can contact our staff directly.";

export async function* runChatTurn(
  input: ChatTurnInput,
  deps: ChatTurnDeps = defaultDeps,
): AsyncGenerator<ChatEvent> {
  const { business, conversationId, message } = input;
  yield { type: "start", conversationId };

  try {
    // History first, so it doesn't include the message we're about to save.
    const history = await listRecentMessages(business.id, conversationId, CHAT.historyMessages);
    await addMessage(business.id, conversationId, { role: "user", content: message });

    // Retrieval uses only the latest message. A follow-up like "and on Saturdays?" retrieves
    // poorly; rewriting it into a standalone question is a later improvement.
    const retrieval = await deps.retrieve({ businessId: business.id, query: message });
    const sources = groupSources(retrieval.chunks);
    const citable = sources.map(toCitation);
    yield { type: "sources", sources: citable };
    if (input.debug)
      yield { type: "debug_retrieval", retrieval: debugRetrieval(retrieval, sources) };

    const request = buildChatRequest({
      business,
      history,
      message,
      sources,
      now: input.now ?? new Date(),
      signal: input.signal,
    });
    const llm = withUsageLogging(deps.llm(), { businessId: business.id, conversationId });

    let result: LLMResult | undefined;
    for await (const event of llm.stream(request)) {
      if (event.type === "text_delta") yield { type: "delta", text: event.text };
      if (event.type === "done") result = event.result;
      // No tools yet (Phase 4), so there are no tool_call events to handle.
    }
    if (!result) throw new Error("The model stream ended without a result");
    if (input.debug) yield { type: "debug_usage", usage: debugUsage(result) };

    let text = result.text;
    if (result.stopReason === "refusal") {
      // A partial answer may already be on screen; close it with a clear message.
      const reply = text ? `\n\n${REFUSAL_REPLY}` : REFUSAL_REPLY;
      yield { type: "delta", text: reply };
      text += reply;
    }

    const citations = extractCitations(text, citable);
    const messageId = await addMessage(business.id, conversationId, {
      role: "assistant",
      content: text,
      citations,
      stopReason: result.stopReason,
      model: result.model,
    });
    yield { type: "done", messageId, citations, stopReason: result.stopReason };
  } catch (error) {
    // The visitor left: nobody is listening, and the usage log already recorded the call.
    if (input.signal?.aborted) return;
    console.error("Chat turn failed", { businessId: business.id, conversationId }, error);
    yield { type: "error", ...visitorError(error) };
  }
}

function debugRetrieval(retrieval: RetrieveResult, sources: ChatSource[]): DebugRetrieval {
  const numbers = new Map(sources.map((source) => [source.key, source.n]));
  const toDebug = (chunk: RetrievedChunk, sent: boolean): DebugChunk => ({
    n: sent ? (numbers.get(sourceKey(chunk)) ?? null) : null,
    title: chunk.title,
    url: chunk.sourceUrl,
    headingPath: chunk.headingPath,
    content: chunk.content,
    score: chunk.score,
  });
  return {
    minScore: retrieval.minScore,
    chunks: [
      ...retrieval.chunks.map((chunk) => toDebug(chunk, true)),
      ...retrieval.belowThreshold.map((chunk) => toDebug(chunk, false)),
    ],
    embeddingTokens: retrieval.usage.inputTokens,
    embeddingCostUsd: retrieval.usage.costUsd,
    embeddingMs: Math.round(retrieval.usage.latencyMs),
  };
}

function debugUsage(result: LLMResult): DebugUsage {
  return {
    requestedModel: result.requestedModel,
    model: result.model,
    stopReason: result.stopReason,
    ...result.usage,
    ttftMs: result.timing.ttftMs,
    totalMs: result.timing.totalMs,
  };
}

/** What the visitor sees: no internals (keys, stack traces), only whether to retry. */
function visitorError(error: unknown): { message: string; retryable: boolean } {
  if (error instanceof LLMError && error.retryable) {
    return {
      message: "The assistant is busy right now. Please try again in a moment.",
      retryable: true,
    };
  }
  return {
    message:
      "Sorry, something went wrong. Please try again later or contact the business directly.",
    retryable: false,
  };
}

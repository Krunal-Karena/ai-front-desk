import "server-only";
import { addMessage, listRecentMessages } from "@/lib/db/conversations";
import { redactSensitive } from "@/lib/guardrails/redact";
import {
  screenVisitorMessage,
  sensitiveModelNote,
  sensitiveNotice,
} from "@/lib/guardrails/sensitive";
import type { Business } from "@/lib/db/schema";
import { getLLMProvider, LLMError, type LLMProvider, type LLMResult } from "@/lib/llm";
import { withUsageLogging } from "@/lib/llm/logging";
import { retrieve, type RetrieveResult, type RetrievedChunk } from "@/lib/rag/retrieve";
import { chatTools, type ChatTool, type ToolContext } from "@/lib/tools";
import { runToolCalls, toLLMTools, type ToolOutcome } from "@/lib/tools/run";
import { extractCitations } from "./citations";
import { toStoredToolCall } from "./tool-record";
import { CHAT } from "./config";
import { buildChatRequest, groupSources, sourceKey, toCitation, type ChatSource } from "./prompt";
import type {
  ChatEvent,
  DebugChunk,
  DebugRetrieval,
  DebugToolCall,
  DebugUsage,
  StoredToolCall,
} from "./types";

/**
 * One chat turn, end to end (RAG):
 *
 *   load history → screen and save the visitor's message → retrieve → build prompt
 *   → stream the model's answer (running any tools it asks for, then calling it again)
 *   → save the answer with its citations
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
  tools: (business: Business) => ChatTool[];
};

const defaultDeps: ChatTurnDeps = { llm: getLLMProvider, retrieve, tools: chatTools };

/** Shown when the model declined. It never reaches the visitor as an empty bubble. */
export const REFUSAL_REPLY =
  "Sorry, I can't help with that here. For anything else about our services, I'm happy to help, or you can contact our staff directly.";

/** Shown when the model still wanted tools after CHAT.maxModelCalls calls. */
export const TOOL_LIMIT_REPLY =
  "Sorry, I couldn't finish that just now. Please try again, or contact our staff directly.";

export async function* runChatTurn(
  input: ChatTurnInput,
  deps: ChatTurnDeps = defaultDeps,
): AsyncGenerator<ChatEvent> {
  const { business, conversationId, message } = input;
  // The whole turn as the visitor waits for it (retrieval, every model call, tools), saved
  // with the answer for the metrics dashboard.
  const turnStarted = performance.now();
  let turnTtftMs: number | null = null;
  yield { type: "start", conversationId };

  try {
    // History first, so it doesn't include the message we're about to save.
    const history = await listRecentMessages(business.id, conversationId, CHAT.historyMessages);

    // Sensitive data: card/SSN numbers never go further than this line; health details reach
    // the model for this turn only (it must still spot an emergency) and are never stored.
    const screened = screenVisitorMessage(message);
    await addMessage(business.id, conversationId, { role: "user", content: screened.forStorage });

    // Retrieval uses only the latest message. A follow-up like "and on Saturdays?" retrieves
    // poorly; rewriting it into a standalone question is a later improvement.
    const retrieval = await deps.retrieve({
      businessId: business.id,
      conversationId,
      query: screened.forModel,
    });
    const sources = groupSources(retrieval.chunks);
    const citable = sources.map(toCitation);
    yield { type: "sources", sources: citable };
    if (input.debug)
      yield { type: "debug_retrieval", retrieval: debugRetrieval(retrieval, sources) };

    const tools = deps.tools(business);
    const request = buildChatRequest({
      business,
      history,
      message: screened.forModel,
      notes: screened.kinds.length ? [sensitiveModelNote(screened.kinds)] : [],
      sources,
      tools: toLLMTools(tools),
      now: input.now ?? new Date(),
      signal: input.signal,
    });
    const llm = withUsageLogging(deps.llm(), { businessId: business.id, conversationId });
    const toolContext: ToolContext = {
      businessId: business.id,
      conversationId,
      now: input.now ?? new Date(),
      signal: input.signal,
    };

    // The tool loop. Each round: call the model; if it stops to ask for tools, run them,
    // append its message and all the results, and call it again with the longer history.
    // It ends when the model answers without asking for tools, or at the cap.
    const messages = [...request.messages];
    const results: LLMResult[] = [];
    const toolCalls: StoredToolCall[] = [];
    let text = "";
    // The gentle "please don't share that here" is ours, not the model's: same words every
    // time, and shown even if the model call fails. The answer follows on a new paragraph.
    if (screened.kinds.length) {
      text = sensitiveNotice(screened.kinds);
      yield { type: "delta", text };
    }
    let result: LLMResult;
    let hitToolLimit = false;
    const started = performance.now();
    let ttftMs: number | null = null;
    while (true) {
      let roundResult: LLMResult | undefined;
      let roundHasText = false;
      for await (const event of llm.stream({ ...request, messages })) {
        if (event.type === "text_delta") {
          // Text from an earlier round ("Let me check that.") stays on screen; start the
          // next round's text on a new paragraph.
          if (!roundHasText && text) {
            yield { type: "delta", text: "\n\n" };
            text += "\n\n";
          }
          roundHasText = true;
          ttftMs ??= Math.round(performance.now() - started);
          turnTtftMs ??= Math.round(performance.now() - turnStarted);
          yield { type: "delta", text: event.text };
          text += event.text;
        }
        if (event.type === "done") roundResult = event.result;
        // tool_call events repeat result.toolCalls, which we read after the stream ends.
      }
      if (!roundResult) throw new Error("The model stream ended without a result");
      results.push(roundResult);
      result = roundResult;

      // Run tools only on a clean tool_use stop (never after max_tokens or a refusal).
      if (result.stopReason !== "tool_use" || result.toolCalls.length === 0) break;
      if (results.length >= CHAT.maxModelCalls) {
        hitToolLimit = true;
        break;
      }

      for (const call of result.toolCalls) {
        yield {
          type: "tool_status",
          callId: call.id,
          label: statusLabel(tools, call.name),
          state: "running",
        };
      }
      const outcomes = await runToolCalls(result.toolCalls, tools, toolContext);
      for (const outcome of outcomes) {
        yield {
          type: "tool_status",
          callId: outcome.call.id,
          label: statusLabel(tools, outcome.call.name),
          state: outcome.status === "ok" ? "done" : "failed",
        };
        if (input.debug) yield { type: "debug_tool", tool: debugTool(outcome) };
        toolCalls.push(toStoredToolCall(outcome));
      }
      // The model's message goes back unchanged (with its tool calls and any thinking),
      // followed by every result in one message, matched to the calls by id.
      messages.push(result.message, { role: "tool", results: outcomes.map((o) => o.result) });
    }
    if (input.debug) {
      const timing = { ttftMs, totalMs: Math.round(performance.now() - started) };
      yield { type: "debug_usage", usage: debugUsage(results, timing) };
    }

    // Endings that need a closing line, so the visitor never sees a dead end.
    const closing =
      result.stopReason === "refusal" ? REFUSAL_REPLY : hitToolLimit ? TOOL_LIMIT_REPLY : null;
    if (closing) {
      const reply = text ? `\n\n${closing}` : closing;
      yield { type: "delta", text: reply };
      text += reply;
    }

    const citations = extractCitations(text, citable);
    const messageId = await addMessage(business.id, conversationId, {
      role: "assistant",
      // In case the model echoed a number back anyway.
      content: redactSensitive(text),
      citations,
      stopReason: result.stopReason,
      model: result.model,
      toolCalls,
      ttftMs: turnTtftMs,
      latencyMs: Math.round(performance.now() - turnStarted),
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

/**
 * The turn's model calls summed. Cost is null if any call's cost is unknown. Timing is the
 * whole turn on the wall clock (tool time included): what the visitor actually waited.
 */
function debugUsage(
  results: LLMResult[],
  timing: { ttftMs: number | null; totalMs: number },
): DebugUsage {
  const last = results.at(-1)!;
  const sum = (pick: (r: LLMResult) => number) => results.reduce((n, r) => n + pick(r), 0);
  const costs = results.map((r) => r.usage.costUsd);
  return {
    requestedModel: last.requestedModel,
    model: last.model,
    stopReason: last.stopReason,
    inputTokens: sum((r) => r.usage.inputTokens),
    outputTokens: sum((r) => r.usage.outputTokens),
    cacheReadTokens: sum((r) => r.usage.cacheReadTokens),
    cacheWriteTokens: sum((r) => r.usage.cacheWriteTokens),
    costUsd: costs.some((c) => c === null) ? null : sum((r) => r.usage.costUsd ?? 0),
    ...timing,
    modelCalls: results.length,
  };
}

function debugTool(outcome: ToolOutcome): DebugToolCall {
  return {
    callId: outcome.call.id,
    name: outcome.call.name,
    input: outcome.call.input,
    output: outcome.output,
    isError: outcome.status !== "ok",
    status: outcome.status,
    ms: outcome.ms,
  };
}

/** A made-up tool name has no label; show something neutral. */
function statusLabel(tools: readonly ChatTool[], name: string): string {
  return tools.find((tool) => tool.name === name)?.statusLabel ?? "Working on it…";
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

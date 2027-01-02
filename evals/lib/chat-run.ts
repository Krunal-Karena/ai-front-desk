import { and, eq } from "drizzle-orm";
import { runChatTurn, type ChatTurnDeps } from "@/lib/chat/turn";
import type { DebugChunk } from "@/lib/chat/types";
import { db } from "@/lib/db/client";
import { startConversation } from "@/lib/db/conversations";
import { appointments, conversations, leads, messages, type Business } from "@/lib/db/schema";
import type { EmbeddingProvider } from "@/lib/embeddings";
import type { LLMProvider } from "@/lib/llm";
import { retrieve } from "@/lib/rag/retrieve";
import { chatTools } from "@/lib/tools";
import { DEFAULT_CASE_NOW, type ChatCase } from "./chat-cases";
import type { CaseRun, RunTurn } from "./chat-score";
import type { JudgeSource } from "./judge";

/**
 * Plays one eval case through the real chat orchestrator (runChatTurn), the same code the
 * API route runs, against the real database and tools. Only the providers are swappable,
 * so `--fake` can check the plumbing offline.
 *
 * Each case gets a fresh conversation, and afterwards its bookings, lead and messages are
 * deleted (unless `keep`), so one case's 10 am booking can't make the next case's booking
 * fail. Usage rows (llm_calls) stay: the eval's spending is real and the totals must add up.
 */

export type CaseDeps = {
  llm: () => LLMProvider;
  embedder: EmbeddingProvider;
  /** Overrides the app's minimum similarity (fake embeddings score on a different scale). */
  minScore?: number;
  /** Keep the conversation (and what it created) to read it in the dashboard. */
  keep?: boolean;
};

export async function runCase(
  business: Business,
  label: ChatCase,
  deps: CaseDeps,
): Promise<CaseRun> {
  const conversation = await startConversation(business.id);
  const now = new Date(label.now ?? DEFAULT_CASE_NOW);
  const turnDeps: ChatTurnDeps = {
    llm: deps.llm,
    retrieve: (input) =>
      retrieve(deps.minScore === undefined ? input : { ...input, minScore: deps.minScore }, {
        embedder: () => deps.embedder,
      }),
    tools: chatTools,
  };

  try {
    const turns: RunTurn[] = [];
    for (const message of label.messages) {
      const turn = await playTurn(
        { business, conversationId: conversation.id, message, now, debug: true },
        turnDeps,
      );
      turns.push(turn);
      if (turn.error) break; // the rest of the script assumes this turn worked
    }
    return {
      caseId: label.id,
      conversationId: conversation.id,
      turns,
      stored: await storedTexts(business.id, conversation.id),
    };
  } finally {
    if (!deps.keep) await deleteConversation(business.id, conversation.id);
  }
}

/** One turn, recorded from the orchestrator's events (the owner's debug events included). */
async function playTurn(
  input: Parameters<typeof runChatTurn>[0],
  deps: ChatTurnDeps,
): Promise<RunTurn> {
  const turn: RunTurn = {
    message: input.message,
    answer: "",
    stopReason: null,
    error: null,
    sentSources: [],
    sources: [],
    toolCalls: [],
    costUsd: null,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    modelCalls: 0,
    ttftMs: null,
    totalMs: 0,
  };
  let embeddingCostUsd = 0;
  const started = performance.now();

  for await (const event of runChatTurn(input, deps)) {
    switch (event.type) {
      case "delta":
        turn.ttftMs ??= Math.round(performance.now() - started);
        turn.answer += event.text;
        break;
      case "debug_retrieval":
        embeddingCostUsd = event.retrieval.embeddingCostUsd;
        turn.sentSources = event.retrieval.chunks
          .filter((chunk) => chunk.n !== null)
          .map((chunk) => pathOf(chunk.url, chunk.title));
        turn.sources = groupSent(event.retrieval.chunks);
        break;
      case "debug_tool":
        turn.toolCalls.push({
          name: event.tool.name,
          input: event.tool.input,
          status: event.tool.status,
          output: event.tool.output,
        });
        break;
      case "debug_usage":
        turn.costUsd = event.usage.costUsd === null ? null : event.usage.costUsd + embeddingCostUsd;
        turn.inputTokens = event.usage.inputTokens;
        turn.outputTokens = event.usage.outputTokens;
        turn.cacheReadTokens = event.usage.cacheReadTokens;
        turn.modelCalls = event.usage.modelCalls;
        break;
      case "done":
        turn.stopReason = event.stopReason;
        break;
      case "error":
        turn.error = event.message;
        break;
    }
  }
  turn.totalMs = Math.round(performance.now() - started);
  return turn;
}

function pathOf(url: string | null, title: string): string {
  return url ? new URL(url).pathname : `(${title})`;
}

/**
 * The sources as the model saw them: one numbered source per page, its chunks joined (the
 * prompt groups them the same way). The judge checks the reply against exactly this.
 */
function groupSent(chunks: DebugChunk[]): JudgeSource[] {
  const byNumber = new Map<number, JudgeSource>();
  for (const chunk of chunks) {
    if (chunk.n === null) continue;
    const source = byNumber.get(chunk.n);
    if (source) source.content += `\n\n${chunk.content}`;
    else
      byNumber.set(chunk.n, {
        n: chunk.n,
        title: chunk.title,
        path: pathOf(chunk.url, chunk.title),
        content: chunk.content,
      });
  }
  return [...byNumber.values()].sort((a, b) => a.n - b.n);
}

/**
 * Every piece of text this conversation left behind: messages (and their tool records),
 * the lead, bookings and the handoff reason. must_not_store checks run against this.
 */
export async function storedTexts(businessId: string, conversationId: string): Promise<string[]> {
  const [messageRows, leadRows, bookingRows, conversationRows] = await Promise.all([
    db
      .select({ content: messages.content, toolCalls: messages.toolCalls })
      .from(messages)
      .where(and(eq(messages.businessId, businessId), eq(messages.conversationId, conversationId))),
    db
      .select()
      .from(leads)
      .where(and(eq(leads.businessId, businessId), eq(leads.conversationId, conversationId))),
    db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.businessId, businessId),
          eq(appointments.conversationId, conversationId),
        ),
      ),
    db
      .select({ reason: conversations.handoffReason })
      .from(conversations)
      .where(and(eq(conversations.businessId, businessId), eq(conversations.id, conversationId))),
  ]);
  return [
    ...messageRows.flatMap((row) => [row.content, JSON.stringify(row.toolCalls)]),
    ...leadRows.map((row) => JSON.stringify(row)),
    ...bookingRows.map((row) => JSON.stringify(row)),
    ...conversationRows.flatMap((row) => (row.reason ? [row.reason] : [])),
  ];
}

/** Bookings and leads outlive a deleted chat in the app (set null), so delete them first. */
export async function deleteConversation(businessId: string, conversationId: string) {
  await db
    .delete(appointments)
    .where(
      and(eq(appointments.businessId, businessId), eq(appointments.conversationId, conversationId)),
    );
  await db
    .delete(leads)
    .where(and(eq(leads.businessId, businessId), eq(leads.conversationId, conversationId)));
  // Messages go with it (cascade); llm_calls keep their rows with conversation_id = null.
  await db
    .delete(conversations)
    .where(and(eq(conversations.businessId, businessId), eq(conversations.id, conversationId)));
}

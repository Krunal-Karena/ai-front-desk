import type { LLMStopReason } from "../llm/types";

/**
 * Shared chat types. Pure module (no server code): the DB schema, the API route and the
 * browser-side chat UI (task 3.3) all import it.
 */

export const MESSAGE_ROLES = ["user", "assistant"] as const;
export type MessageRole = (typeof MESSAGE_ROLES)[number];

/**
 * A source the answer may point to with "[n]". Numbered per page (or per FAQ/file
 * source), not per chunk, so two excerpts of the same page share one number and one link.
 */
export type Citation = {
  n: number;
  title: string;
  /** The page's address; null for pasted FAQs and uploaded files. */
  url: string | null;
};

/** A retrieved chunk as the playground's debug panel shows it. */
export type DebugChunk = {
  /** The source number it was given in the prompt; null if it scored below the threshold. */
  n: number | null;
  title: string;
  url: string | null;
  headingPath: string[];
  content: string;
  score: number;
};

/** What retrieval did for this message (owner debug only). */
export type DebugRetrieval = {
  minScore: number;
  /** Nearest first: the chunks sent to the model, then the ones cut by minScore. */
  chunks: DebugChunk[];
  embeddingTokens: number;
  embeddingCostUsd: number;
  embeddingMs: number;
};

/** What the model call used and how long it took (owner debug only). */
export type DebugUsage = {
  requestedModel: string;
  model: string;
  stopReason: LLMStopReason;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  ttftMs: number | null;
  totalMs: number;
};

/**
 * What POST /api/chat streams, one Server-Sent Event each, in this order:
 *   start → sources → delta* → done   (or → error at any point after start)
 * With `debug` (the business owner's playground only), `debug_retrieval` follows `sources`
 * and `debug_usage` comes just before `done`.
 */
export type ChatEvent =
  /** Sent first, so the client can continue this conversation next turn. */
  | { type: "start"; conversationId: string }
  /** What retrieval found for this message (may be empty). */
  | { type: "sources"; sources: Citation[] }
  /** The next piece of the answer's text. */
  | { type: "delta"; text: string }
  /** The answer is complete and saved. `citations` are the sources it actually cited. */
  | { type: "done"; messageId: string; citations: Citation[]; stopReason: LLMStopReason }
  /** Something failed. `message` is safe to show the visitor. */
  | { type: "error"; message: string; retryable: boolean }
  | { type: "debug_retrieval"; retrieval: DebugRetrieval }
  | { type: "debug_usage"; usage: DebugUsage };

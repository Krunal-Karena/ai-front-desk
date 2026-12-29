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

/**
 * What POST /api/chat streams, one Server-Sent Event each, in this order:
 *   start → sources → delta* → done   (or → error at any point after start)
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
  | { type: "error"; message: string; retryable: boolean };

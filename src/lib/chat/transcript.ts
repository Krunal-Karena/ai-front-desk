import type { ChatEvent, Citation, DebugRetrieval, DebugUsage } from "./types";
import type { LLMStopReason } from "../llm/types";

/**
 * The chat UI's state, and how each streamed event changes it. Pure functions (no React),
 * so the trickiest part of the UI is unit-tested; the component only renders the state.
 */

export type UserEntry = { role: "user"; id: string; content: string };

export type AssistantEntry = {
  role: "assistant";
  id: string;
  content: string;
  /**
   * - streaming: text is arriving
   * - done: complete and saved
   * - error: failed
   * - stopped: the owner pressed Stop
   */
  status: "streaming" | "done" | "error" | "stopped";
  /** Everything retrieval offered the model ([n] markers point here). */
  sources: Citation[];
  /** The sources the final answer cited. */
  citations: Citation[];
  stopReason?: LLMStopReason;
  error?: { message: string; retryable: boolean };
  retrieval?: DebugRetrieval;
  usage?: DebugUsage;
};

export type Entry = UserEntry | AssistantEntry;

export type ChatState = { conversationId: string | null; entries: Entry[] };

export const EMPTY_CHAT: ChatState = { conversationId: null, entries: [] };

/**
 * Shows the visitor's message and an empty answer right away, before the server replies
 * ("optimistic UI"): the chat feels instant even though retrieval takes a moment.
 */
export function startTurn(
  state: ChatState,
  message: string,
  ids: { user: string; assistant: string },
): ChatState {
  return {
    ...state,
    entries: [
      ...state.entries,
      { role: "user", id: ids.user, content: message },
      {
        role: "assistant",
        id: ids.assistant,
        content: "",
        status: "streaming",
        sources: [],
        citations: [],
      },
    ],
  };
}

/** Applies one server event to the answer with id `assistantId`. */
export function applyEvent(state: ChatState, assistantId: string, event: ChatEvent): ChatState {
  if (event.type === "start") return { ...state, conversationId: event.conversationId };
  return updateAnswer(state, assistantId, (entry) => {
    switch (event.type) {
      case "sources":
        return { ...entry, sources: event.sources };
      case "delta":
        return { ...entry, content: entry.content + event.text };
      case "done":
        return {
          ...entry,
          status: "done",
          citations: event.citations,
          stopReason: event.stopReason,
        };
      case "error":
        return {
          ...entry,
          status: "error",
          error: { message: event.message, retryable: event.retryable },
        };
      case "debug_retrieval":
        return { ...entry, retrieval: event.retrieval };
      case "debug_usage":
        return { ...entry, usage: event.usage };
    }
  });
}

/** The turn ended without `done` or `error` from the server (Stop, or a network failure). */
export function endTurn(
  state: ChatState,
  assistantId: string,
  outcome: { stopped: true } | { error: string },
): ChatState {
  return updateAnswer(state, assistantId, (entry) => {
    if (entry.status !== "streaming") return entry;
    if ("stopped" in outcome) return { ...entry, status: "stopped" };
    return { ...entry, status: "error", error: { message: outcome.error, retryable: true } };
  });
}

function updateAnswer(
  state: ChatState,
  assistantId: string,
  update: (entry: AssistantEntry) => AssistantEntry,
): ChatState {
  return {
    ...state,
    entries: state.entries.map((entry) =>
      entry.role === "assistant" && entry.id === assistantId ? update(entry) : entry,
    ),
  };
}

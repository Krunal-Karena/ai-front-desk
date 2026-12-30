import type {
  ChatEvent,
  Citation,
  DebugRetrieval,
  DebugToolCall,
  DebugUsage,
  ToolStatusState,
} from "./types";
import type { LLMStopReason } from "../llm/types";

/**
 * The chat UI's state, and how each streamed event changes it. Pure functions (no React),
 * so the trickiest part of the UI is unit-tested; the component only renders the state.
 */

/** A tool call as the chat shows it: "Checking availability…" while running. */
export type ToolActivity = { callId: string; label: string; state: ToolStatusState };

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
  /** Tool calls in this turn, in the order they started. */
  tools: ToolActivity[];
  stopReason?: LLMStopReason;
  error?: { message: string; retryable: boolean };
  retrieval?: DebugRetrieval;
  usage?: DebugUsage;
  /** Owner debug: each tool call's input and output. */
  toolCalls?: DebugToolCall[];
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
        tools: [],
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
      case "tool_status":
        return { ...entry, tools: upsertTool(entry.tools, event) };
      case "debug_retrieval":
        return { ...entry, retrieval: event.retrieval };
      case "debug_usage":
        return { ...entry, usage: event.usage };
      case "debug_tool":
        return { ...entry, toolCalls: [...(entry.toolCalls ?? []), event.tool] };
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

/** "running" adds the call; "done"/"failed" update it in place. */
function upsertTool(tools: ToolActivity[], status: ToolActivity): ToolActivity[] {
  const activity = { callId: status.callId, label: status.label, state: status.state };
  return tools.some((tool) => tool.callId === status.callId)
    ? tools.map((tool) => (tool.callId === status.callId ? activity : tool))
    : [...tools, activity];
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

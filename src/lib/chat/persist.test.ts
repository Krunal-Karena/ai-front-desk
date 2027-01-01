import { describe, expect, it } from "vitest";
import { parseStoredChat, serializeChat } from "./persist";
import { applyEvent, EMPTY_CHAT, startTurn, type ChatState } from "./transcript";

const CONVERSATION = "7c6f1c1e-8d1a-4a53-9e0f-4d8c2b1e6f00";

function finishedChat(): ChatState {
  let state = startTurn(EMPTY_CHAT, "Hi", { user: "u1", assistant: "a1" });
  state = applyEvent(state, "a1", { type: "start", conversationId: CONVERSATION });
  state = applyEvent(state, "a1", { type: "delta", text: "Hello!" });
  state = applyEvent(state, "a1", {
    type: "done",
    messageId: "m1",
    citations: [],
    stopReason: "end_turn",
  });
  return state;
}

describe("chat persistence", () => {
  it("round-trips a finished chat", () => {
    const state = finishedChat();
    const restored = parseStoredChat(serializeChat(state));
    expect(restored.conversationId).toBe(CONVERSATION);
    expect(restored.entries.map((e) => [e.role, e.content])).toEqual([
      ["user", "Hi"],
      ["assistant", "Hello!"],
    ]);
  });

  it("leaves out an answer still streaming and owner debug data", () => {
    let state = finishedChat();
    state = startTurn(state, "More?", { user: "u2", assistant: "a2" });
    state = {
      ...state,
      entries: state.entries.map((e) =>
        e.role === "assistant" && e.id === "a1"
          ? { ...e, usage: { modelCalls: 1 } as never, stopReason: "end_turn" }
          : e,
      ),
    };
    const stored = JSON.parse(serializeChat(state));
    expect(stored.entries.map((e: { id: string }) => e.id)).toEqual(["u1", "a1", "u2"]);
    expect(stored.entries[1]).not.toHaveProperty("usage");
  });

  it("falls back to an empty chat for missing, broken or unexpected data", () => {
    expect(parseStoredChat(null)).toEqual(EMPTY_CHAT);
    expect(parseStoredChat("{not json")).toEqual(EMPTY_CHAT);
    expect(parseStoredChat(JSON.stringify({ conversationId: "x", entries: [] }))).toEqual(
      EMPTY_CHAT,
    );
    expect(
      parseStoredChat(JSON.stringify({ conversationId: null, entries: [{ role: "system" }] })),
    ).toEqual(EMPTY_CHAT);
  });
});

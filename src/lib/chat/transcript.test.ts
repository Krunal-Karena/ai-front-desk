import { describe, expect, it } from "vitest";
import { applyEvent, EMPTY_CHAT, endTurn, startTurn, type AssistantEntry } from "./transcript";
import type { ChatEvent } from "./types";

const IDS = { user: "u1", assistant: "a1" };

function answer(state: { entries: unknown[] }): AssistantEntry {
  return state.entries.at(-1) as AssistantEntry;
}

function play(events: ChatEvent[]) {
  return events.reduce(
    (state, event) => applyEvent(state, "a1", event),
    startTurn(EMPTY_CHAT, "Hi", IDS),
  );
}

describe("chat transcript", () => {
  it("shows the message and an empty streaming answer right away", () => {
    const state = startTurn(EMPTY_CHAT, "How much is a cleaning?", IDS);
    expect(state.entries).toEqual([
      { role: "user", id: "u1", content: "How much is a cleaning?" },
      {
        role: "assistant",
        id: "a1",
        content: "",
        status: "streaming",
        sources: [],
        citations: [],
      },
    ]);
  });

  it("builds the answer from the stream", () => {
    const source = { n: 1, title: "Prices", url: "https://m.example/prices" };
    const state = play([
      { type: "start", conversationId: "c1" },
      { type: "sources", sources: [source] },
      { type: "delta", text: "It's $120" },
      { type: "delta", text: " [1]." },
      { type: "done", messageId: "m1", citations: [source], stopReason: "end_turn" },
    ]);
    expect(state.conversationId).toBe("c1");
    expect(answer(state)).toMatchObject({
      content: "It's $120 [1].",
      status: "done",
      sources: [source],
      citations: [source],
      stopReason: "end_turn",
    });
  });

  it("records a server error", () => {
    const state = play([
      { type: "start", conversationId: "c1" },
      { type: "error", message: "Busy", retryable: true },
    ]);
    expect(answer(state)).toMatchObject({
      status: "error",
      error: { message: "Busy", retryable: true },
    });
  });

  it("marks a stopped answer, but leaves a finished one alone", () => {
    const streaming = play([{ type: "delta", text: "Partial" }]);
    expect(answer(endTurn(streaming, "a1", { stopped: true })).status).toBe("stopped");

    const done = play([{ type: "done", messageId: "m1", citations: [], stopReason: "end_turn" }]);
    expect(answer(endTurn(done, "a1", { error: "network" })).status).toBe("done");
  });

  it("only touches the answer it's for", () => {
    const first = play([{ type: "done", messageId: "m1", citations: [], stopReason: "end_turn" }]);
    const second = startTurn(first, "Again", { user: "u2", assistant: "a2" });
    const after = applyEvent(second, "a2", { type: "delta", text: "New" });
    expect(after.entries[1]).toEqual(first.entries[1]);
    expect(answer(after).content).toBe("New");
  });
});

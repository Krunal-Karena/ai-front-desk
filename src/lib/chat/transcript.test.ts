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
        tools: [],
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

  it("tracks tool calls by id as they start and finish", () => {
    const label = "Checking availability…";
    const state = play([
      { type: "tool_status", callId: "t1", label, state: "running" },
      { type: "tool_status", callId: "t2", label, state: "running" },
      { type: "tool_status", callId: "t2", label, state: "failed" },
      { type: "tool_status", callId: "t1", label, state: "done" },
    ]);
    expect(answer(state).tools).toEqual([
      { callId: "t1", label, state: "done" },
      { callId: "t2", label, state: "failed" },
    ]);
  });

  it("collects tool debug details in order", () => {
    const tool = { name: "x", input: {}, output: 1, isError: false, status: "ok" as const, ms: 3 };
    const state = play([
      { type: "debug_tool", tool: { ...tool, callId: "t1" } },
      { type: "debug_tool", tool: { ...tool, callId: "t2" } },
    ]);
    expect(answer(state).toolCalls?.map((call) => call.callId)).toEqual(["t1", "t2"]);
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

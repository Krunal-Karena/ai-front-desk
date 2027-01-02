import { describe, expect, it } from "vitest";
import { encodeSSE } from "./sse";
import { createSSEParser, readChatEvents, toChatEvent } from "./sse-client";
import type { ChatEvent } from "./types";

const EVENTS: ChatEvent[] = [
  { type: "start", conversationId: "c1" },
  { type: "sources", sources: [{ n: 1, title: "Prices", url: "https://m.example/prices" }] },
  { type: "tool_status", callId: "t1", label: "Checking availability…", state: "running" },
  { type: "tool_status", callId: "t1", label: "Checking availability…", state: "done" },
  {
    type: "debug_tool",
    tool: {
      callId: "t1",
      name: "check",
      input: { day: "mon" },
      output: [],
      isError: false,
      status: "ok",
      ms: 4,
    },
  },
  { type: "delta", text: "Cleaning is $120 [1].\nAsk away!" },
  { type: "done", messageId: "m1", citations: [], stopReason: "end_turn" },
];

/** A Response whose body arrives in the given pieces, like a slow network. */
function streamed(pieces: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece));
        controller.close();
      },
    }),
  );
}

async function collect(response: Response) {
  const events: ChatEvent[] = [];
  for await (const event of readChatEvents(response)) events.push(event);
  return events;
}

describe("createSSEParser", () => {
  it("keeps a frame split across pieces until it's complete", () => {
    const push = createSSEParser();
    expect(push('event: delta\ndata: {"te')).toEqual([]);
    expect(push('xt":"Hi"}\n')).toEqual([]);
    expect(push("\nevent: delta\n")).toEqual([{ event: "delta", data: '{"text":"Hi"}' }]);
  });

  it("handles CRLF line endings, multi-line data and comments", () => {
    const push = createSSEParser();
    expect(push(": keep-alive\r\n\r\nevent: x\r\ndata: a\r\ndata: b\r\n\r\n")).toEqual([
      { event: "x", data: "a\nb" },
    ]);
  });

  it("treats a CRLF split between pieces as one line break", () => {
    const push = createSSEParser();
    expect(push("event: x\r")).toEqual([]);
    expect(push("\ndata: a\r")).toEqual([]);
    expect(push("\n\r\n")).toEqual([{ event: "x", data: "a" }]);
  });
});

describe("readChatEvents", () => {
  const body = EVENTS.map(encodeSSE).join("");

  it("reads what the server's encoder wrote", async () => {
    expect(await collect(streamed([body]))).toEqual(EVENTS);
  });

  it("gives the same events however the bytes are split", async () => {
    const pieces = body.match(/[\s\S]{1,7}/g)!;
    expect(await collect(streamed(pieces))).toEqual(EVENTS);
  });

  it("decodes multi-byte characters split between pieces", async () => {
    const bytes = new TextEncoder().encode(encodeSSE({ type: "delta", text: "café ✓" }));
    const response = new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
          controller.close();
        },
      }),
    );
    expect(await collect(response)).toEqual([{ type: "delta", text: "café ✓" }]);
  });
});

describe("toChatEvent", () => {
  it("rejects events the client doesn't know", () => {
    expect(() => toChatEvent({ event: "surprise", data: "{}" })).toThrow();
    expect(() => toChatEvent({ event: "delta", data: '{"text":42}' })).toThrow();
  });
});

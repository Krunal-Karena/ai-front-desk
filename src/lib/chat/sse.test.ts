import { describe, expect, it } from "vitest";
import { encodeSSE, toSSEStream } from "./sse";
import type { ChatEvent } from "./types";

describe("encodeSSE", () => {
  it("writes the event name and its data as one JSON line", () => {
    expect(encodeSSE({ type: "delta", text: "Hi\nthere" })).toBe(
      'event: delta\ndata: {"text":"Hi\\nthere"}\n\n',
    );
  });
});

describe("toSSEStream", () => {
  it("streams every event as a frame, then closes", async () => {
    async function* events(): AsyncGenerator<ChatEvent> {
      yield { type: "start", conversationId: "c1" };
      yield { type: "delta", text: "Hello" };
    }
    const text = await new Response(toSSEStream(events())).text();
    expect(text).toBe(
      'event: start\ndata: {"conversationId":"c1"}\n\nevent: delta\ndata: {"text":"Hello"}\n\n',
    );
  });

  it("ends the generator when the client cancels", async () => {
    let cleanedUp = false;
    async function* events(): AsyncGenerator<ChatEvent> {
      try {
        yield { type: "start", conversationId: "c1" };
        yield { type: "delta", text: "never read" };
      } finally {
        cleanedUp = true;
      }
    }
    const reader = toSSEStream(events()).getReader();
    await reader.read();
    await reader.cancel();
    expect(cleanedUp).toBe(true);
  });
});

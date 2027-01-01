import { describe, expect, it } from "vitest";
import type { ToolOutcome } from "@/lib/tools/run";
import { MAX_STORED_OUTPUT_CHARS, redactStrings, toStoredToolCall } from "./tool-record";

function outcome(input: unknown, output: unknown): ToolOutcome {
  return {
    call: { type: "tool_call", id: "call_1", name: "capture_lead", input },
    status: "ok",
    result: { toolCallId: "call_1", content: "{}", isError: false },
    output,
    ms: 12,
  };
}

describe("redactStrings", () => {
  it("redacts card numbers anywhere in nested values and leaves other values alone", () => {
    const value = { note: "card 4111 1111 1111 1111", tags: ["ok", "ssn 123-45-6789"], n: 3 };
    expect(redactStrings(value)).toEqual({
      note: "card [redacted]",
      tags: ["ok", "ssn [redacted]"],
      n: 3,
    });
  });
});

describe("toStoredToolCall", () => {
  it("keeps name, status, time, and redacted input and output", () => {
    expect(
      toStoredToolCall(
        outcome({ name: "Ana", notes: "card 4111 1111 1111 1111" }, { saved: true }),
      ),
    ).toEqual({
      name: "capture_lead",
      status: "ok",
      ms: 12,
      input: { name: "Ana", notes: "card [redacted]" },
      output: { saved: true },
    });
  });

  it("replaces an oversized output with a note", () => {
    const big = { slots: "x".repeat(MAX_STORED_OUTPUT_CHARS) };
    expect(toStoredToolCall(outcome({}, big)).output).toMatch(
      /^\[output not kept: \d+ characters\]$/,
    );
  });
});

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { parseStructured } from "./structured";

const verdict = z.strictObject({ supported: z.boolean(), reason: z.string().min(1) });

describe("parseStructured", () => {
  it("returns the validated value", () => {
    expect(
      parseStructured(
        { stopReason: "end_turn", text: '{"supported":true,"reason":"ok"}' },
        verdict,
      ),
    ).toEqual({ ok: true, value: { supported: true, reason: "ok" } });
  });

  it("rejects replies that didn't finish normally, even if they parse", () => {
    const text = '{"supported":true,"reason":"ok"}';
    expect(parseStructured({ stopReason: "max_tokens", text }, verdict)).toEqual({
      ok: false,
      reason: "stopped with max_tokens",
    });
    expect(parseStructured({ stopReason: "invalid_output", text }, verdict).ok).toBe(false);
  });

  it("rejects text that isn't JSON", () => {
    expect(parseStructured({ stopReason: "end_turn", text: "Sure! {" }, verdict)).toEqual({
      ok: false,
      reason: "reply is not valid JSON",
    });
  });

  it("rejects JSON that breaks the schema, naming the field", () => {
    expect(
      parseStructured(
        { stopReason: "end_turn", text: '{"supported":"yes","reason":"x"}' },
        verdict,
      ),
    ).toMatchObject({ ok: false, reason: expect.stringContaining("supported") });
  });
});

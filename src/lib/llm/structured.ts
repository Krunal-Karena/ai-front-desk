import type { z } from "zod";
import type { LLMResult } from "./types";

/**
 * Reading a structured-output reply (a request sent with `responseSchema`). The provider
 * constrains generation, but we still check, in order: that the model finished normally
 * (a cut-off or refused reply is not a verdict), that the text is JSON, and that the JSON
 * passes the same Zod schema. Any failure is a value, not a throw, so a caller such as the
 * eval judge can record "no verdict" and carry on.
 */
export type StructuredResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export function parseStructured<S extends z.ZodType>(
  result: Pick<LLMResult, "stopReason" | "text">,
  schema: S,
): StructuredResult<z.output<S>> {
  if (result.stopReason !== "end_turn") {
    return { ok: false, reason: `stopped with ${result.stopReason}` };
  }
  let json: unknown;
  try {
    json = JSON.parse(result.text);
  } catch {
    return { ok: false, reason: "reply is not valid JSON" };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      reason:
        `reply doesn't match the schema: ${issue?.path.join(".") || "(root)"} ${issue?.message ?? ""}`.trim(),
    };
  }
  return { ok: true, value: parsed.data };
}

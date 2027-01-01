import { redactForStorage } from "@/lib/guardrails/sensitive";
import type { ToolOutcome } from "@/lib/tools/run";
import type { StoredToolCall } from "./types";

/**
 * What we keep of a tool call for the transcript view. Tool inputs are written by the model
 * from the visitor's words, so every string in them (and in the output) goes through the
 * same redaction as other stored text. Huge outputs are replaced by a note: the transcript
 * needs to show what happened, not archive every slot list.
 */
export const MAX_STORED_OUTPUT_CHARS = 4000;

export function toStoredToolCall(outcome: ToolOutcome): StoredToolCall {
  const output = redactStrings(outcome.output);
  const outputLength = JSON.stringify(output ?? null).length;
  return {
    name: outcome.call.name,
    status: outcome.status,
    ms: outcome.ms,
    input: redactStrings(outcome.call.input),
    output:
      outputLength > MAX_STORED_OUTPUT_CHARS
        ? `[output not kept: ${outputLength} characters]`
        : output,
  };
}

/** Redacts every string inside a JSON-like value (objects and arrays walked recursively). */
export function redactStrings(value: unknown): unknown {
  if (typeof value === "string") return redactForStorage(value);
  if (Array.isArray(value)) return value.map(redactStrings);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactStrings(v)]));
  }
  return value;
}

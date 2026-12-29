import "server-only";
import { db } from "./client";
import { llmCalls, type NewLLMCall } from "./schema";

/**
 * Stores one model call's usage. Never throws: losing a log row is bad, but failing a
 * visitor's chat (or an ingestion step) because the log write failed would be worse.
 * Failures go to the server log instead.
 */
export async function recordLLMCall(call: NewLLMCall): Promise<void> {
  try {
    await db.insert(llmCalls).values(call);
  } catch (error) {
    console.error("Failed to record LLM call", { kind: call.kind, model: call.model }, error);
  }
}

export type RecordLLMCall = typeof recordLLMCall;

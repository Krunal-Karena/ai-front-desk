import type { z } from "zod";

/**
 * How tool calling works: we describe each tool to the model (name, what it's for, the JSON
 * shape of its input). When the model decides a tool would help, it stops and *proposes* a
 * call ("check_availability with {date: ...}"). It can't run anything itself: our code
 * validates the proposal, runs it, and sends the result back so the model can continue.
 */

/** Who and when a tool call is for. Set by the server, never by the model. */
export type ToolContext = {
  businessId: string;
  conversationId: string;
  now: Date;
  signal?: AbortSignal;
};

/**
 * One tool, defined once. `inputSchema` is the single source of truth: the adapter turns it
 * into the JSON Schema the model sees, and the runner re-checks every call against it.
 */
export type ChatTool<Schema extends z.ZodType = z.ZodType> = {
  /** Letters, digits, "_" or "-"; what the model calls. */
  name: string;
  /** For the model: what the tool does and when to use it. */
  description: string;
  inputSchema: Schema;
  /** Shown to the visitor while the tool runs, e.g. "Checking availability…". */
  statusLabel: string;
  /**
   * Runs the call with validated input. The return value is sent to the model as JSON.
   * Throw a ToolError for an outcome the model should explain (e.g. "that slot is taken").
   */
  execute(input: z.output<Schema>, context: ToolContext): Promise<unknown>;
};

/** Gives the tool's input its type from the schema. */
export function defineTool<Schema extends z.ZodType>(tool: ChatTool<Schema>): ChatTool<Schema> {
  return tool;
}

/**
 * A failure whose message is meant for the model (and through it, the visitor). Any other
 * error is treated as a bug: logged, with a generic message sent to the model instead.
 */
export class ToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolError";
  }
}

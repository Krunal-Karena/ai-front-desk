import type { z } from "zod";
import type { LLMTool, ToolCallPart, ToolResult } from "../llm/types";
import { ToolError, type ChatTool, type ToolContext } from "./types";

/**
 * Running the calls a model proposed. The model's input is untrusted: even with strict
 * schemas on the provider side, the server re-validates every call with the tool's Zod
 * schema (a provider can have bugs, a different provider may not enforce schemas at all,
 * and Zod also checks rules JSON Schema can't express). Every outcome, success or failure,
 * becomes a tool result the model reads, so it can recover instead of the turn crashing.
 */

const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** The tools as the LLM layer describes them to the model. Checks names are valid and unique. */
export function toLLMTools(tools: readonly ChatTool[]): LLMTool[] {
  const seen = new Set<string>();
  for (const tool of tools) {
    if (!TOOL_NAME.test(tool.name)) throw new Error(`Invalid tool name: "${tool.name}"`);
    if (seen.has(tool.name)) throw new Error(`Duplicate tool name: "${tool.name}"`);
    seen.add(tool.name);
  }
  return tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
}

export type ToolOutcomeStatus = "ok" | "unknown_tool" | "invalid_input" | "failed";

export type ToolOutcome = {
  call: ToolCallPart;
  status: ToolOutcomeStatus;
  /** What goes back to the model. */
  result: ToolResult;
  /** The tool's return value, or the error sent instead (for the owner's debug panel). */
  output: unknown;
  ms: number;
};

export async function runToolCall(
  call: ToolCallPart,
  tools: readonly ChatTool[],
  context: ToolContext,
): Promise<ToolOutcome> {
  const started = performance.now();
  const finish = (status: ToolOutcomeStatus, output: unknown): ToolOutcome => ({
    call,
    status,
    result: {
      toolCallId: call.id,
      content: JSON.stringify(output ?? null),
      isError: status !== "ok",
    },
    output,
    ms: Math.round(performance.now() - started),
  });

  const tool = tools.find((candidate) => candidate.name === call.name);
  if (!tool) {
    return finish("unknown_tool", {
      error: `There is no tool named "${call.name}". Use only the tools provided.`,
    });
  }

  const parsed = tool.inputSchema.safeParse(call.input);
  if (!parsed.success) {
    // The issues tell the model exactly what to fix on its next try.
    return finish("invalid_input", {
      error: "Invalid input",
      issues: describeIssues(parsed.error),
    });
  }

  try {
    return finish("ok", await tool.execute(parsed.data, context));
  } catch (error) {
    if (error instanceof ToolError) return finish("failed", { error: error.message });
    // A bug or an outage: details stay in the server log, not in the model's context.
    console.error("Tool failed", { tool: call.name, businessId: context.businessId }, error);
    return finish("failed", {
      error:
        "The tool failed unexpectedly. Tell the visitor you couldn't complete this right now and offer to connect them with staff.",
    });
  }
}

/**
 * Runs every call from one model reply concurrently (they're independent by definition:
 * the model proposed them together). Results keep the calls' order.
 */
export function runToolCalls(
  calls: readonly ToolCallPart[],
  tools: readonly ChatTool[],
  context: ToolContext,
): Promise<ToolOutcome[]> {
  return Promise.all(calls.map((call) => runToolCall(call, tools, context)));
}

function describeIssues(error: z.ZodError): { path: string; message: string }[] {
  return error.issues.map((issue) => ({
    path: issue.path.map(String).join(".") || "(input)",
    message: issue.message,
  }));
}

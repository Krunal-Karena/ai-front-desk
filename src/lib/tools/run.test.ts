import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ToolCallPart } from "../llm/types";
import { runToolCall, runToolCalls, toLLMTools } from "./run";
import { defineTool, ToolError, type ToolContext } from "./types";

const context: ToolContext = {
  businessId: "biz-1",
  conversationId: "conv-1",
  now: new Date("2026-12-30T15:00:00Z"),
};

const echo = defineTool({
  name: "echo",
  description: "Repeats a word.",
  inputSchema: z.object({ word: z.string().min(1), times: z.int().min(1).max(3).default(1) }),
  statusLabel: "Echoing…",
  execute: async ({ word, times }, ctx) => ({ said: word.repeat(times), business: ctx.businessId }),
});

const full = defineTool({
  name: "full",
  description: "Always reports a business-rule failure.",
  inputSchema: z.object({}),
  statusLabel: "Trying…",
  execute: async () => {
    throw new ToolError("That slot was just taken.");
  },
});

const broken = defineTool({
  name: "broken",
  description: "Always crashes.",
  inputSchema: z.object({}),
  statusLabel: "Trying…",
  execute: async () => {
    throw new Error("connection refused at 10.0.0.5");
  },
});

const tools = [echo, full, broken];
const call = (name: string, input: unknown, id = `call-${name}`): ToolCallPart => ({
  type: "tool_call",
  id,
  name,
  input,
});

describe("toLLMTools", () => {
  it("describes each tool by name, description and schema", () => {
    expect(toLLMTools([echo])).toEqual([
      { name: "echo", description: "Repeats a word.", inputSchema: echo.inputSchema },
    ]);
  });

  it("rejects duplicate and invalid names", () => {
    expect(() => toLLMTools([echo, echo])).toThrow(/Duplicate/);
    expect(() => toLLMTools([{ ...echo, name: "check availability" }])).toThrow(/Invalid/);
  });
});

describe("runToolCall", () => {
  it("runs a valid call with parsed input (defaults applied) and the server's context", async () => {
    const outcome = await runToolCall(call("echo", { word: "hi" }), tools, context);
    expect(outcome.status).toBe("ok");
    expect(outcome.output).toEqual({ said: "hi", business: "biz-1" });
    expect(outcome.result).toEqual({
      toolCallId: "call-echo",
      content: '{"said":"hi","business":"biz-1"}',
      isError: false,
    });
  });

  it("sends schema problems back to the model instead of running the tool", async () => {
    const execute = vi.spyOn(echo, "execute");
    const outcome = await runToolCall(call("echo", { word: "", times: 9 }), tools, context);
    expect(execute).not.toHaveBeenCalled();
    expect(outcome.status).toBe("invalid_input");
    expect(outcome.result.isError).toBe(true);
    const sent = JSON.parse(outcome.result.content);
    expect(sent.error).toBe("Invalid input");
    expect(sent.issues.map((issue: { path: string }) => issue.path)).toEqual(["word", "times"]);
    execute.mockRestore();
  });

  it("rejects a tool the model made up", async () => {
    const outcome = await runToolCall(call("delete_everything", {}), tools, context);
    expect(outcome.status).toBe("unknown_tool");
    expect(outcome.result.isError).toBe(true);
    expect(outcome.result.content).toContain("Use only the tools provided");
  });

  it("passes a ToolError's message to the model", async () => {
    const outcome = await runToolCall(call("full", {}), tools, context);
    expect(outcome.status).toBe("failed");
    expect(JSON.parse(outcome.result.content)).toEqual({ error: "That slot was just taken." });
  });

  it("hides unexpected errors from the model", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await runToolCall(call("broken", {}), tools, context);
    expect(outcome.status).toBe("failed");
    expect(outcome.result.isError).toBe(true);
    expect(outcome.result.content).not.toContain("10.0.0.5");
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("runToolCalls", () => {
  it("runs parallel calls concurrently and keeps their order", async () => {
    let running = 0;
    let peak = 0;
    const slow = defineTool({
      name: "slow",
      description: "Waits a bit.",
      inputSchema: z.object({ ms: z.number() }),
      statusLabel: "Waiting…",
      execute: async ({ ms }) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, ms));
        running -= 1;
        return ms;
      },
    });
    const outcomes = await runToolCalls(
      [call("slow", { ms: 30 }, "a"), call("slow", { ms: 5 }, "b"), call("nope", {}, "c")],
      [slow],
      context,
    );
    expect(peak).toBe(2);
    expect(outcomes.map((o) => [o.result.toolCallId, o.status])).toEqual([
      ["a", "ok"],
      ["b", "ok"],
      ["c", "unknown_tool"],
    ]);
  });
});

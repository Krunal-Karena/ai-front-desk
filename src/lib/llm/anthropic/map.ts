import { transformJSONSchema } from "@anthropic-ai/sdk/lib/transform-json-schema";
import type {
  BetaContentBlock,
  BetaContentBlockParam,
  BetaJSONOutputFormat,
  BetaMessage,
  BetaMessageParam,
  BetaStopReason,
  BetaTextBlockParam,
  BetaTool,
  BetaUsage,
} from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { z } from "zod";
import { llmCostUsd, sumCosts, type TokenCounts } from "../pricing";
import type {
  AssistantPart,
  LLMMessage,
  LLMRequest,
  LLMResult,
  LLMStopReason,
  LLMTiming,
  LLMTool,
  LLMUsage,
  ToolCallPart,
} from "../types";

/**
 * Pure translation between our provider-neutral types and Claude's Messages API.
 * No network here, so every rule below is unit-tested (map.test.ts).
 */

export const PROVIDER = "anthropic";

// ── Requests ────────────────────────────────────────────────────────────────────────

/**
 * The system prompt as two blocks. The cache breakpoint sits on the stable block: the
 * API caches everything up to it (tools, then the stable system text), so later requests
 * read that prefix from cache. The dynamic block comes after, so changing it each turn
 * doesn't invalidate the cache. Prefixes under the model's minimum (~1-4k tokens) are
 * silently not cached; that's fine, it just costs normal price.
 */
export function toAnthropicSystem(system: LLMRequest["system"]): BetaTextBlockParam[] {
  const blocks: BetaTextBlockParam[] = [
    { type: "text", text: system.stable, cache_control: { type: "ephemeral" } },
  ];
  if (system.dynamic) blocks.push({ type: "text", text: system.dynamic });
  return blocks;
}

/**
 * Tools as Claude sees them. `strict: true` makes the API constrain the model's tool input
 * to the schema (when it stops with `tool_use`). Strict mode supports a subset of JSON
 * Schema, so the SDK's transformJSONSchema moves unsupported rules (lengths, min/max) into
 * the description; our server-side Zod check still enforces all of them.
 *
 * Not set: `eager_input_streaming`. It streams tool input as it's generated but turns off
 * the server's validation; our tool inputs are a few short fields, so there's nothing to
 * gain and we keep the check.
 */
export function toAnthropicTools(tools: LLMTool[]): BetaTool[] {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    strict: true,
    // io: "input" = the shape the model must send (fields with defaults are optional).
    input_schema: transformJSONSchema(
      z.toJSONSchema(tool.inputSchema, { io: "input" }),
    ) as BetaTool.InputSchema,
  }));
}

/**
 * Structured output as Claude takes it (`output_config.format`). Same conversion as tool
 * schemas: the API constrains generation to a subset of JSON Schema, so unsupported rules
 * move into descriptions and our Zod parse re-checks them.
 */
export function toAnthropicOutputFormat(schema: z.ZodType): BetaJSONOutputFormat {
  return {
    type: "json_schema",
    schema: transformJSONSchema(z.toJSONSchema(schema, { io: "input" })),
  };
}

export function toAnthropicMessages(messages: LLMMessage[]): BetaMessageParam[] {
  return messages.map((message): BetaMessageParam => {
    switch (message.role) {
      case "user":
        return { role: "user", content: message.content };
      case "assistant":
        return {
          role: "assistant",
          content:
            typeof message.content === "string"
              ? message.content
              : message.content.flatMap(toAnthropicBlock),
        };
      case "tool":
        // All results for the previous turn's calls, in one user message.
        return {
          role: "user",
          content: message.results.map((result) => ({
            type: "tool_result" as const,
            tool_use_id: result.toolCallId,
            content: result.content,
            is_error: result.isError ?? false,
          })),
        };
    }
  });
}

function toAnthropicBlock(part: AssistantPart): BetaContentBlockParam[] {
  switch (part.type) {
    case "text":
      return [{ type: "text", text: part.text }];
    case "tool_call":
      return [{ type: "tool_use", id: part.id, name: part.name, input: part.input }];
    case "provider":
      // Another vendor's block means nothing to Claude: drop it.
      if (part.provider !== PROVIDER || !isBlock(part.data)) return [];
      // Thinking and fallback blocks go back byte-for-byte: the API checks their signatures.
      return [part.data as BetaContentBlockParam];
  }
}

function isBlock(value: unknown): value is { type: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

// ── Responses ───────────────────────────────────────────────────────────────────────

/**
 * Refusal fallbacks: if a safety check declines mid-answer, the API lets another model
 * continue in the same response and marks the switch with a `fallback` block. Blocks the
 * declining model produced before the *last* fallback block (its thinking, its half-made
 * tool calls) must not be sent back, and its tool calls must never run, even if the turn
 * ends with `end_turn`. Text before the boundary stays: the visitor already saw it, and
 * the next model continued from it. (We use no server tools, so their paired blocks,
 * which could also stay, never appear.)
 */
export function replayableBlocks(content: BetaContentBlock[]): BetaContentBlock[] {
  const boundary = content.findLastIndex((block) => block.type === "fallback");
  if (boundary === -1) return content;
  // Before the boundary keep only text and (earlier) fallback markers, in place: the API
  // uses the markers' positions to validate the thinking blocks around them.
  return content.filter(
    (block, i) => i >= boundary || block.type === "text" || block.type === "fallback",
  );
}

export function toAssistantParts(content: BetaContentBlock[]): AssistantPart[] {
  return content.map((block): AssistantPart => {
    if (block.type === "text") return { type: "text", text: block.text };
    if (block.type === "tool_use") {
      return { type: "tool_call", id: block.id, name: block.name, input: block.input };
    }
    // Thinking, redacted thinking, fallback markers, ...: opaque, replayed verbatim.
    return { type: "provider", provider: PROVIDER, data: block };
  });
}

export function mapStopReason(reason: BetaStopReason | null): LLMStopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
    case "model_context_window_exceeded":
      return "max_tokens";
    case "refusal":
      return "refusal";
    case "schema_enforcement_failed":
      return "invalid_output";
    default:
      // pause_turn, server_timeout, compaction (features we don't use), or null.
      return "other";
  }
}

/**
 * Token counts and cost. With fallbacks, top-level `usage` covers only the attempt that
 * produced the final answer; `usage.iterations` lists every attempt with the model that
 * ran it, each billed at that model's rates. So when iterations are present we sum them.
 */
export function usageFromAnthropic(usage: BetaUsage, servedModel: string): LLMUsage {
  const attempts: { model: string; tokens: TokenCounts }[] = [];
  for (const entry of usage.iterations ?? []) {
    if (entry.type !== "message" && entry.type !== "fallback_message") continue;
    attempts.push({
      model: entry.model ?? servedModel,
      tokens: {
        inputTokens: entry.input_tokens,
        outputTokens: entry.output_tokens,
        cacheReadTokens: entry.cache_read_input_tokens,
        cacheWriteTokens: entry.cache_creation_input_tokens,
      },
    });
  }
  if (attempts.length === 0) {
    attempts.push({
      model: servedModel,
      tokens: {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      },
    });
  }

  const sum = (key: keyof TokenCounts) => attempts.reduce((n, a) => n + a.tokens[key], 0);
  return {
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    cacheReadTokens: sum("cacheReadTokens"),
    cacheWriteTokens: sum("cacheWriteTokens"),
    costUsd: sumCosts(attempts.map((a) => llmCostUsd(a.model, a.tokens))),
  };
}

/**
 * The model that wrote the final answer. After a fallback *before* any output, the
 * response's `model` already names the fallback model. After one *mid-stream*, `model`
 * (sent at the start of the stream) still names the model that declined, so the last
 * fallback block's `to` is the reliable answer.
 */
export function servedModel(message: BetaMessage): string {
  const last = message.content.findLast((block) => block.type === "fallback");
  return last?.type === "fallback" ? last.to.model : message.model;
}

export function toLLMResult(
  message: BetaMessage,
  requestedModel: string,
  timing: LLMTiming,
): LLMResult {
  const stopReason = mapStopReason(message.stop_reason);
  const model = servedModel(message);
  const content = toAssistantParts(replayableBlocks(message.content));
  const text = content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  // Run tools only on a clean `tool_use` stop. On max_tokens or a refusal a call can be
  // cut off mid-input (and a truncated input can still look valid).
  const toolCalls =
    stopReason === "tool_use"
      ? content.filter((part): part is ToolCallPart => part.type === "tool_call")
      : [];

  const result: LLMResult = {
    stopReason,
    providerStopReason: message.stop_reason,
    message: { role: "assistant", content },
    text,
    toolCalls,
    requestedModel,
    model,
    usage: usageFromAnthropic(message.usage, model),
    timing,
  };
  if (stopReason === "refusal") {
    // Branch on stop_reason, never on stop_details: details can be missing on a refusal.
    const details = message.stop_details;
    result.refusal = { category: details?.type === "refusal" ? (details.category ?? null) : null };
  }
  return result;
}

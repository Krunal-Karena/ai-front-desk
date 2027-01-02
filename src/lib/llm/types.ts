import type { z } from "zod";

/**
 * The provider-neutral LLM contract. App code (the chat endpoint, evals) talks only to
 * these types; each vendor's SDK types stay inside its adapter (src/lib/llm/anthropic/).
 *
 * How a chat model is called, in one paragraph: the API is stateless, so every request
 * sends the whole conversation as a list of messages (user, assistant, tool results),
 * plus a system prompt (the standing instructions) and the tools the model may ask for.
 * The model replies with one new assistant message, streamed token by token, and a stop
 * reason saying why it stopped (finished, wants a tool, ran out of room, refused).
 */

/** Plain text written by the model (or by us, when replaying history). */
export type TextPart = { type: "text"; text: string };

/** The model asking us to run a tool. It only *proposes* the call; our code decides. */
export type ToolCallPart = { type: "tool_call"; id: string; name: string; input: unknown };

/**
 * A vendor-specific block that must be sent back unchanged inside the same tool loop
 * (e.g. Claude's thinking blocks and fallback markers). Only the adapter that produced it
 * looks inside; other adapters drop it.
 */
export type ProviderPart = { type: "provider"; provider: string; data: unknown };

export type AssistantPart = TextPart | ToolCallPart | ProviderPart;

/** The outcome of one tool call, matched to the call by id. */
export type ToolResult = {
  toolCallId: string;
  /** What the model reads: usually JSON text. */
  content: string;
  /** True when the tool failed or the input was invalid, so the model can recover. */
  isError?: boolean;
};

export type LLMMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | AssistantPart[] }
  /**
   * The results of *every* call from the previous assistant message, together. Splitting
   * parallel results across messages teaches models to stop making parallel calls.
   */
  | { role: "tool"; results: ToolResult[] };

/**
 * A tool the model may call. The Zod schema is the single source of truth: it becomes the
 * JSON Schema the model sees, and the server re-validates every call's input with it.
 */
export type LLMTool = {
  name: string;
  description: string;
  inputSchema: z.ZodType;
};

export type LLMRequest = {
  /**
   * `stable` is identical on every request (role, rules, policies): providers can cache
   * it, so later requests skip re-reading it. `dynamic` changes per request (retrieved
   * sources, today's date) and goes after, so it doesn't break that cache.
   */
  system: { stable: string; dynamic?: string };
  messages: LLMMessage[];
  tools?: LLMTool[];
  /**
   * Structured output: constrain the reply's text to JSON matching this schema (e.g. an
   * eval judge's verdict). Read it with parseStructured(), which still validates with Zod:
   * a provider's constraint isn't a guarantee we rely on.
   */
  responseSchema?: z.ZodType;
  /** Cap on generated tokens (thinking included). Default LLM_DEFAULTS.maxTokens. */
  maxTokens?: number;
  /** Cancels the request, e.g. when the visitor closes the chat. */
  signal?: AbortSignal;
};

/**
 * Why the model stopped. Always check this before using the reply:
 * - end_turn: finished normally.
 * - tool_use: wants the tool calls in `toolCalls` run, then to be called again.
 * - max_tokens: cut off (token cap or context window); the text is incomplete.
 * - refusal: a safety check declined (any fallback models declined too).
 * - invalid_output: the output never matched a tool's schema; discard it.
 * - other: anything else (timeouts, pauses); treat as incomplete.
 */
export type LLMStopReason =
  "end_turn" | "tool_use" | "max_tokens" | "refusal" | "invalid_output" | "other";

/** Token counts for one call (summed over fallback attempts) and what they cost. */
export type LLMUsage = {
  /** Input tokens read at full price. */
  inputTokens: number;
  /** Generated tokens, including hidden thinking. */
  outputTokens: number;
  /** Input tokens served from the prompt cache (much cheaper). */
  cacheReadTokens: number;
  /** Input tokens written to the prompt cache (a little dearer than normal input). */
  cacheWriteTokens: number;
  /** null when a model that served the call has no price in pricing.ts. */
  costUsd: number | null;
};

export type LLMTiming = {
  /** Time to first visible text token: what the visitor feels as "it started answering". */
  ttftMs: number | null;
  totalMs: number;
};

export type LLMResult = {
  stopReason: LLMStopReason;
  /** The vendor's own stop reason, for logs. */
  providerStopReason: string | null;
  /** The assistant message to append to history (safe to send back as-is). */
  message: { role: "assistant"; content: AssistantPart[] };
  /** All text parts joined: what the visitor saw. */
  text: string;
  /** Calls to run. Empty unless stopReason is "tool_use". */
  toolCalls: ToolCallPart[];
  /** The model the request asked for. */
  requestedModel: string;
  /** The model that produced the final answer (differs after a fallback). */
  model: string;
  usage: LLMUsage;
  timing: LLMTiming;
  /** Set when stopReason is "refusal". The category can be null. */
  refusal?: { category: string | null };
};

export type LLMStreamEvent =
  | { type: "text_delta"; text: string }
  /** A safety check declined and another model took over mid-answer. Text so far stays. */
  | { type: "fallback"; fromModel: string; toModel: string }
  /** Emitted after the stream ends, only for calls that are safe to run. */
  | { type: "tool_call"; call: ToolCallPart }
  | { type: "done"; result: LLMResult };

export interface LLMProvider {
  /** "anthropic", "openai", ... (logged with every call). */
  readonly name: string;
  /** The model requests ask for. */
  readonly model: string;
  /**
   * Streams one model reply. Always ends with a `done` event, or throws an LLMError.
   * Chat replies are always streamed: visitors see the answer appear as it's written.
   */
  stream(request: LLMRequest): AsyncIterable<LLMStreamEvent>;
}

/**
 * A failed call, classified so the caller can react without knowing the vendor:
 * `retryable` failures (rate limit, overload, network) are worth "try again in a moment";
 * the rest are bugs or configuration problems.
 */
export type LLMErrorKind =
  "auth" | "rate_limit" | "overloaded" | "bad_request" | "connection" | "aborted" | "unknown";

export class LLMError extends Error {
  readonly kind: LLMErrorKind;
  readonly retryable: boolean;
  /** HTTP status from the provider, when there was one. */
  readonly status: number | undefined;

  constructor(kind: LLMErrorKind, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, { cause: options?.cause });
    this.name = "LLMError";
    this.kind = kind;
    this.status = options?.status;
    this.retryable = kind === "rate_limit" || kind === "overloaded" || kind === "connection";
  }
}

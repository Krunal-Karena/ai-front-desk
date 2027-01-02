import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { LLM_DEFAULTS, type LLMEffort } from "../config";
import { LLMError, type LLMProvider, type LLMRequest, type LLMStreamEvent } from "../types";
import {
  PROVIDER,
  toAnthropicMessages,
  toAnthropicOutputFormat,
  toAnthropicSystem,
  toAnthropicTools,
  toLLMResult,
} from "./map";

/**
 * LLMProvider backed by Claude's Messages API, streamed. The SDK's types stay in this
 * folder.
 *
 * Request choices (see docs/notes for the why):
 * - Thinking: adaptive (the model decides how much to think). On Opus 5.5 it can't be
 *   turned off; `effort` is the dial.
 * - Tools: `tool_choice: auto`. This model rejects forcing a tool; the prompt says when
 *   to use one and `strict` tools keep the input schema-valid.
 * - Refusal fallbacks: if a safety check declines, the API retries on a fallback model
 *   it picks per refusal category ("default"), inside the same request and stream.
 * - Structured output (`responseSchema`) via `output_config.format`; a reply that breaks
 *   the schema stops with schema_enforcement_failed, mapped to "invalid_output".
 * - No assistant prefill (the model rejects it) and no temperature (removed).
 */

/** Server-side refusal fallbacks are a beta feature, enabled per request with this flag. */
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type AnthropicProviderOptions = {
  apiKey: string;
  model: string;
  effort: LLMEffort;
  /** For tests: point the SDK at a local fake server. */
  baseURL?: string;
  maxRetries?: number;
  timeoutMs?: number;
};

export function createAnthropicProvider(options: AnthropicProviderOptions): LLMProvider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    // The SDK retries 408/409/429/5xx and dropped connections with backoff, honouring
    // Retry-After. Retries happen before any token streams, so nothing is shown twice.
    maxRetries: options.maxRetries ?? LLM_DEFAULTS.maxRetries,
    timeout: options.timeoutMs ?? LLM_DEFAULTS.timeoutMs,
  });

  async function* stream(request: LLMRequest): AsyncGenerator<LLMStreamEvent> {
    const params: MessageCreateParamsStreaming = {
      model: options.model,
      max_tokens: request.maxTokens ?? LLM_DEFAULTS.maxTokens,
      system: toAnthropicSystem(request.system),
      messages: toAnthropicMessages(request.messages),
      thinking: { type: "adaptive" },
      output_config: {
        effort: options.effort,
        ...(request.responseSchema && {
          format: toAnthropicOutputFormat(request.responseSchema),
        }),
      },
      betas: [FALLBACK_BETA],
      fallbacks: "default",
      stream: true,
    };
    if (request.tools?.length) {
      params.tools = toAnthropicTools(request.tools);
      params.tool_choice = { type: "auto" };
    }

    const started = performance.now();
    let ttftMs: number | null = null;

    try {
      const messageStream = client.beta.messages.stream(params, { signal: request.signal });

      for await (const event of messageStream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          ttftMs ??= Math.round(performance.now() - started);
          yield { type: "text_delta", text: event.delta.text };
        } else if (
          event.type === "content_block_start" &&
          event.content_block.type === "fallback"
        ) {
          yield {
            type: "fallback",
            fromModel: event.content_block.from.model,
            toModel: event.content_block.to.model,
          };
        }
      }

      // The SDK assembles the complete message from the events (text, tool inputs, usage).
      const final = await messageStream.finalMessage();
      const result = toLLMResult(final, options.model, {
        ttftMs,
        totalMs: Math.round(performance.now() - started),
      });
      // Announce tool calls only now, when we know they're complete and safe to run.
      for (const call of result.toolCalls) yield { type: "tool_call", call };
      yield { type: "done", result };
    } catch (error) {
      throw toLLMError(error);
    }
  }

  return { name: PROVIDER, model: options.model, stream };
}

/** Maps the SDK's typed errors (never their message text) to our provider-neutral kinds. */
export function toLLMError(error: unknown): LLMError {
  if (error instanceof LLMError) return error;
  if (error instanceof Anthropic.APIUserAbortError) {
    return new LLMError("aborted", "Request was cancelled", { cause: error });
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return new LLMError("connection", "Could not reach the Anthropic API", { cause: error });
  }
  if (error instanceof Anthropic.APIError) {
    const status = error.status;
    const options = { status, cause: error };
    if (
      error instanceof Anthropic.AuthenticationError ||
      error instanceof Anthropic.PermissionDeniedError
    ) {
      return new LLMError("auth", `Anthropic rejected the API key (${status})`, options);
    }
    if (error instanceof Anthropic.RateLimitError) {
      return new LLMError("rate_limit", "Anthropic rate limit reached", options);
    }
    if (error instanceof Anthropic.InternalServerError) {
      // 5xx, including 529 "overloaded".
      return new LLMError("overloaded", `Anthropic is unavailable (${status})`, options);
    }
    if (
      error instanceof Anthropic.BadRequestError ||
      error instanceof Anthropic.NotFoundError ||
      error instanceof Anthropic.UnprocessableEntityError
    ) {
      return new LLMError(
        "bad_request",
        `Anthropic rejected the request: ${error.message}`,
        options,
      );
    }
    return new LLMError("unknown", `Anthropic API error: ${error.message}`, options);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new LLMError("unknown", message, { cause: error });
}

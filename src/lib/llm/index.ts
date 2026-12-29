import "server-only";
import { env } from "@/env";
import { createAnthropicProvider } from "./anthropic/client";
import { LLMError, type LLMProvider } from "./types";

export type * from "./types";
export { LLMError } from "./types";

let provider: LLMProvider | undefined;

/**
 * The app's chat model, created on first use. Only Anthropic for now; a second adapter
 * (OpenAI, task 8.4) plugs in here behind the same interface.
 *
 * Without ANTHROPIC_API_KEY we still return a provider whose calls fail with a clear
 * message, so pages that don't chat keep working (same approach as embeddings).
 */
export function getLLMProvider(): LLMProvider {
  if (!env.ANTHROPIC_API_KEY) return missingKeyProvider(env.LLM_MODEL);
  provider ??= createAnthropicProvider({
    apiKey: env.ANTHROPIC_API_KEY,
    model: env.LLM_MODEL,
    effort: env.LLM_EFFORT,
  });
  return provider;
}

function missingKeyProvider(model: string): LLMProvider {
  return {
    name: "anthropic",
    model,
    stream: async function* () {
      throw new LLMError("auth", "ANTHROPIC_API_KEY is not set. Add it to .env to chat.");
    },
  };
}

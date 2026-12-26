import "server-only";
import { env } from "@/env";
import { createOpenAIEmbeddingProvider } from "./openai";
import type { EmbeddingProvider } from "./types";

export type { EmbeddingProvider, EmbeddingResult, EmbeddingUsage } from "./types";

let provider: EmbeddingProvider | undefined;

/** The app's embedding provider, created on first use. */
export function getEmbeddingProvider(): EmbeddingProvider {
  if (!env.OPENAI_API_KEY) {
    throw new Error("OPENAI_API_KEY is not set. Add it to .env to embed content.");
  }
  provider ??= createOpenAIEmbeddingProvider({ apiKey: env.OPENAI_API_KEY });
  return provider;
}

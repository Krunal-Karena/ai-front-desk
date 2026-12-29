import "server-only";
import { env } from "@/env";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "./models";
import { createOpenAIEmbeddingProvider } from "./openai";
import type { EmbeddingProvider } from "./types";

export type { EmbeddingProvider, EmbeddingResult, EmbeddingUsage } from "./types";

let provider: EmbeddingProvider | undefined;

/**
 * The app's embedding provider, created on first use.
 *
 * Without OPENAI_API_KEY we still return a provider: its `model` is known (ingestion compares
 * it with what stored chunks were made from), but `embed()` throws. So the error surfaces
 * exactly where embedding is needed, with a message that says how to fix it.
 */
export function getEmbeddingProvider(): EmbeddingProvider {
  if (!env.OPENAI_API_KEY) return missingKeyProvider;
  provider ??= createOpenAIEmbeddingProvider({ apiKey: env.OPENAI_API_KEY });
  return provider;
}

const missingKeyProvider: EmbeddingProvider = {
  name: "openai",
  model: EMBEDDING_MODEL,
  dimensions: EMBEDDING_DIMENSIONS,
  embed: () =>
    Promise.reject(new Error("OPENAI_API_KEY is not set. Add it to .env to embed content.")),
};

import { env } from "@/env";
import { getEmbeddingProvider, type EmbeddingProvider } from "@/lib/embeddings";
import { fakeEmbeddingProvider } from "../../test/fixtures/fake-embeddings";

/**
 * The real provider (needs OPENAI_API_KEY), or with `--fake` the offline bag-of-words one.
 * Fake scores only prove the pipeline runs; they say nothing about retrieval quality.
 * Chunks are stored per model, so seed and eval must use the same choice.
 */
export function pickEmbedder(fake: boolean): EmbeddingProvider {
  if (fake) return fakeEmbeddingProvider().provider;
  if (!env.OPENAI_API_KEY) {
    console.error(
      "OPENAI_API_KEY is not set. Add it to .env, or pass --fake to check the plumbing offline.",
    );
    process.exit(1);
  }
  return getEmbeddingProvider();
}

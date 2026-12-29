import type { EmbeddingProvider } from "../../src/lib/embeddings/types";
import { EMBEDDING_DIMENSIONS } from "../../src/lib/embeddings/models";

/**
 * A stand-in EmbeddingProvider: no network, no key, deterministic.
 * Each word adds 1 to a bucket chosen by hashing the word ("hashed bag of words"), then the
 * vector is scaled to length 1. Texts sharing words get similar vectors, which is enough
 * for tests. `calls` records every batch of texts it was asked to embed.
 */
export function fakeEmbeddingProvider(options: { failWith?: string; model?: string } = {}) {
  const calls: string[][] = [];
  const model = options.model ?? "fake-embedding";
  const provider: EmbeddingProvider = {
    name: "fake",
    model,
    dimensions: EMBEDDING_DIMENSIONS,
    async embed(texts) {
      calls.push(texts);
      if (options.failWith) throw new Error(options.failWith);
      return {
        vectors: texts.map(fakeVector),
        usage: { model, inputTokens: 0, requests: 1, costUsd: 0, latencyMs: 0 },
      };
    },
  };
  return { provider, calls };
}

export function fakeVector(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let hash = 0;
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    vector[hash % EMBEDDING_DIMENSIONS]! += 1;
  }
  const norm = Math.hypot(...vector) || 1;
  return vector.map((x) => x / norm);
}

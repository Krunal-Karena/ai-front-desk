import "server-only";
import OpenAI from "openai";
import { estimateTokens } from "@/lib/ingestion/tokens";
import { batchTexts, type BatchLimits } from "./batch";
import {
  EMBEDDING_DIMENSIONS,
  EMBEDDING_MODEL,
  OPENAI_EMBEDDING_LIMITS,
  embeddingCostUsd,
} from "./models";
import type { EmbeddingProvider, EmbeddingResult } from "./types";

/**
 * EmbeddingProvider backed by OpenAI's embeddings API. The SDK's types stay in this file.
 *
 * Retries: the official SDK already retries failed requests with exponential backoff and
 * jitter (wait ~0.5s, ~1s, ~2s, ... with randomness so many clients don't retry in
 * lockstep). It retries only errors that can succeed later (408 timeout, 409, 429 rate
 * limit, 5xx, dropped connections), never 400/401, and it honours the server's
 * `Retry-After` header. We set how many tries and how long each may take.
 */
export type OpenAIEmbeddingOptions = {
  apiKey: string;
  /** For tests: point the SDK at a local fake server. */
  baseURL?: string;
  maxRetries?: number;
  timeoutMs?: number;
  batchLimits?: BatchLimits;
};

/**
 * Our token count is an estimate, so stay well under the real caps (2048 inputs, 300k
 * tokens). 100 chunks of ≤800 tokens is ≤80k tokens per request.
 */
const DEFAULT_BATCH_LIMITS: BatchLimits = {
  maxInputs: 100,
  maxTokens: OPENAI_EMBEDDING_LIMITS.maxTokensPerRequest / 3,
};

export function createOpenAIEmbeddingProvider(options: OpenAIEmbeddingOptions): EmbeddingProvider {
  const client = new OpenAI({
    apiKey: options.apiKey,
    baseURL: options.baseURL,
    maxRetries: options.maxRetries ?? 4,
    timeout: options.timeoutMs ?? 30_000,
  });
  const batchLimits = options.batchLimits ?? DEFAULT_BATCH_LIMITS;

  async function embed(texts: string[]): Promise<EmbeddingResult> {
    const started = performance.now();
    const vectors: number[][] = [];
    let inputTokens = 0;
    const batches = texts.length === 0 ? [] : batchTexts(texts, estimateTokens, batchLimits);

    // One batch at a time: simple, and gentle on rate limits. Parallel batches are a
    // possible speed-up once ingestion runs on real sites.
    for (const batch of batches) {
      const response = await client.embeddings.create({
        model: EMBEDDING_MODEL,
        input: batch,
        dimensions: EMBEDDING_DIMENSIONS,
        // Plain JSON numbers. Left out, the SDK asks for base64 and decodes it itself:
        // slightly smaller responses, but a hidden conversion step.
        encoding_format: "float",
      });
      vectors.push(...toOrderedVectors(response.data, batch.length));
      inputTokens += response.usage.prompt_tokens;
    }

    return {
      vectors,
      usage: {
        model: EMBEDDING_MODEL,
        inputTokens,
        requests: batches.length,
        costUsd: embeddingCostUsd(EMBEDDING_MODEL, inputTokens),
        latencyMs: Math.round(performance.now() - started),
      },
    };
  }

  return { name: "openai", model: EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS, embed };
}

/**
 * Each item carries the index of the input it belongs to. Sort by it rather than trusting
 * the array order, and check the shape: a wrong-length vector would fail at insert time
 * (or worse, be stored against the wrong chunk).
 */
function toOrderedVectors(
  data: { index: number; embedding: number[] }[],
  expectedCount: number,
): number[][] {
  if (data.length !== expectedCount) {
    throw new Error(`Embeddings API returned ${data.length} vectors for ${expectedCount} inputs`);
  }
  const sorted = [...data].sort((a, b) => a.index - b.index);
  return sorted.map((item, i) => {
    if (item.index !== i) {
      throw new Error(`Embeddings API returned an unexpected index ${item.index}`);
    }
    if (item.embedding.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`Expected ${EMBEDDING_DIMENSIONS} dimensions, got ${item.embedding.length}`);
    }
    return item.embedding;
  });
}

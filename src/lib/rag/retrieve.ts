import "server-only";
import { searchChunks, type ChunkMatch } from "@/lib/db/chunks";
import {
  getEmbeddingProvider,
  type EmbeddingProvider,
  type EmbeddingUsage,
} from "@/lib/embeddings";
import { withEmbeddingLogging } from "@/lib/embeddings/logging";
import { RETRIEVAL } from "./config";
import { applyMinScore, distanceToScore } from "./threshold";

/**
 * Retrieval: the "R" in RAG.
 *
 * 1. Embed the question with the same model that embedded the chunks.
 * 2. Ask Postgres for this business's k nearest chunks (HNSW index, cosine distance).
 * 3. Turn distances into similarity scores and drop the ones below `minScore`.
 *
 * `businessId` must come from a trusted place (an owner check, or the widget's public
 * key lookup), never from the request body.
 */

export type RetrievedChunk = Omit<ChunkMatch, "distance"> & {
  /** Cosine similarity, 1 = same meaning direction, ~0 = unrelated. */
  score: number;
};

export type RetrieveInput = {
  businessId: string;
  /** Links the question's embedding cost to a chat, when there is one. */
  conversationId?: string | null;
  query: string;
  /** How many nearest chunks to consider. Default RETRIEVAL.defaultK, max RETRIEVAL.maxK. */
  k?: number;
  /** Default RETRIEVAL.minScore. Tests and evals may override it. */
  minScore?: number;
};

export type RetrieveResult = {
  /** Nearest first, all at or above minScore. Empty means "no good match". */
  chunks: RetrievedChunk[];
  /** The top-k results that scored below minScore, nearest first (for debugging). */
  belowThreshold: RetrievedChunk[];
  /** The threshold that was applied. */
  minScore: number;
  /** Cost and latency of embedding the question. */
  usage: EmbeddingUsage;
};

export type RetrieveDeps = { embedder: () => EmbeddingProvider };

const defaultDeps: RetrieveDeps = { embedder: getEmbeddingProvider };

export async function retrieve(
  input: RetrieveInput,
  deps: RetrieveDeps = defaultDeps,
): Promise<RetrieveResult> {
  const query = input.query.trim();
  if (query.length === 0) throw new Error("Query is empty");
  if (query.length > RETRIEVAL.maxQueryChars) {
    throw new Error(`Query is longer than ${RETRIEVAL.maxQueryChars} characters`);
  }
  const k = input.k ?? RETRIEVAL.defaultK;
  if (!Number.isInteger(k) || k < 1 || k > RETRIEVAL.maxK) {
    throw new Error(`k must be a whole number from 1 to ${RETRIEVAL.maxK}`);
  }
  const minScore = input.minScore ?? RETRIEVAL.minScore;

  const embedder = withEmbeddingLogging(deps.embedder(), {
    businessId: input.businessId,
    conversationId: input.conversationId ?? null,
  });
  const { vectors, usage } = await embedder.embed([query]);
  const vector = vectors[0];
  if (!vector) throw new Error("Embedding provider returned no vector for the query");

  const matches = await searchChunks({
    businessId: input.businessId,
    embeddingModel: embedder.model,
    vector,
    limit: k,
  });

  const scored = matches.map(({ distance, ...chunk }) => ({
    ...chunk,
    score: distanceToScore(distance),
  }));
  const { kept, dropped } = applyMinScore(scored, minScore);
  return { chunks: kept, belowThreshold: dropped, minScore, usage };
}

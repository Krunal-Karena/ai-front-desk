/**
 * An embedding model turns text into a vector: a fixed-length list of numbers that places
 * the text's *meaning* as a point in space. Texts that mean similar things land close
 * together ("teeth cleaning cost" sits near "Hygiene visit: $120"), even when they share
 * no words. Retrieval is then "find the stored points closest to the question's point".
 *
 * App code depends only on this interface, never on a vendor SDK, so the provider can be
 * swapped (or faked in tests) without touching ingestion or retrieval.
 */
export interface EmbeddingProvider {
  /** The vendor ("openai", ...), logged with every call. */
  readonly name: string;
  /** Stored on every chunk: vectors from different models can't be compared. */
  readonly model: string;
  /** Length of every vector this provider returns. Must match the database column. */
  readonly dimensions: number;
  /** One vector per input text, in the same order. */
  embed(texts: string[]): Promise<EmbeddingResult>;
}

export type EmbeddingResult = {
  vectors: number[][];
  /** What the call cost us. Logged per call once usage logging exists. */
  usage: EmbeddingUsage;
};

export type EmbeddingUsage = {
  model: string;
  inputTokens: number;
  /** Number of API requests made (batches). */
  requests: number;
  costUsd: number;
  latencyMs: number;
};

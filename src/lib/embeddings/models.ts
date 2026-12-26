/**
 * Embedding model config, in one place. Checked against OpenAI's docs on 2026-12-27:
 * text-embedding-3-small returns 1536 numbers per text and costs $0.02 per 1M input tokens.
 *
 * The model is a code constant, not an env var, on purpose. The vector length is baked
 * into the database column (`vector(1536)`), and vectors from two models live in
 * different "spaces" that can't be compared. Switching models therefore means a migration
 * plus re-embedding every chunk; it should never look like a setting you can just flip.
 */
export const EMBEDDING_MODEL = "text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;

/** USD per 1M input tokens. Embeddings have no output tokens. */
const PRICE_PER_MILLION_TOKENS: Record<string, number> = {
  "text-embedding-3-small": 0.02,
  "text-embedding-3-large": 0.13,
};

/** OpenAI's per-request limits (API reference). */
export const OPENAI_EMBEDDING_LIMITS = {
  maxInputsPerRequest: 2048,
  maxTokensPerRequest: 300_000,
  maxTokensPerInput: 8192,
};

export function embeddingCostUsd(model: string, inputTokens: number): number {
  const price = PRICE_PER_MILLION_TOKENS[model];
  if (price === undefined) throw new Error(`No price configured for embedding model ${model}`);
  return (inputTokens / 1_000_000) * price;
}

/**
 * Retrieval settings in one place, so evals (task 2.6) can tune them.
 *
 * `minScore` depends on the embedding model: each model spreads its scores differently
 * (with text-embedding-3-small, unrelated text tends to score around 0.1–0.2 and a
 * relevant passage 0.4 and up). 0.30 is a starting point to be calibrated by the
 * retrieval eval, not a measured value. After changing EMBEDDING_MODEL, re-check it.
 */
export const RETRIEVAL = {
  /** Chunks handed to the LLM per question. */
  defaultK: 5,
  /** Upper bound for callers (and the inspect page). Keeps prompts and queries small. */
  maxK: 20,
  /** Chunks scoring below this are treated as "no good match". */
  minScore: 0.3,
  /** Longer questions are rejected before we pay to embed them. */
  maxQueryChars: 2000,
} as const;

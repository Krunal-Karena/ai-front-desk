/**
 * Cosine similarity: how closely two vectors point in the same direction.
 *
 *   cos(a, b) = (a · b) / (|a| × |b|)
 *
 * 1 means same direction (same meaning), 0 unrelated, -1 opposite. It ignores length,
 * so a long chunk and a short question can still match. Postgres computes the same thing
 * for us (pgvector's `<=>` returns cosine *distance* = 1 − similarity); this function is
 * for tests, evals and explaining the idea.
 */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector lengths differ: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

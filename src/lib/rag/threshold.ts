/**
 * Pure scoring helpers for retrieval (no DB, no network), so they can be unit-tested.
 *
 * Postgres gives us cosine *distance* (smaller = closer). People and thresholds read
 * better as cosine *similarity* (bigger = closer), so we convert once, here:
 *   similarity = 1 − distance
 * For vectors of length 1 (OpenAI's are), 1 means the same direction, 0 unrelated.
 */

export function distanceToScore(distance: number): number {
  return 1 - distance;
}

export type Scored = { score: number };

/**
 * Splits nearest-first results at the minimum score.
 *
 * `kept` goes to the LLM. If it's empty, the honest answer is "I don't have that
 * information" (plus a handoff), not a guess built from the least-bad chunks: an LLM
 * handed loosely related text will happily answer from it anyway.
 */
export function applyMinScore<T extends Scored>(
  results: T[],
  minScore: number,
): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const result of results) (result.score >= minScore ? kept : dropped).push(result);
  return { kept, dropped };
}

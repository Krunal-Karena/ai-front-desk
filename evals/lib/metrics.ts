/**
 * Retrieval metrics. Pure functions: no DB, no network, unit-tested.
 *
 * - hit rate@k: share of answerable questions where a chunk from a correct page is among
 *   the top k. With k = the number of chunks we send the LLM, it answers "did the model
 *   even get to see the answer?"
 * - MRR (mean reciprocal rank): average of 1/rank of the first correct chunk (1st → 1,
 *   2nd → 0.5, 3rd → 0.33, not found → 0). Rewards putting the answer *first*.
 * - Threshold check: with the minimum score, which answerable questions would get no
 *   chunks ("I don't know" when we could have answered), and which unanswerable ones
 *   would still get chunks (the model might answer from weak matches).
 */

export type RankedResult = { path: string; score: number };

export type CaseResult = {
  id: string;
  question: string;
  expected: string[];
  /** All retrieved chunks, nearest first (a page can appear more than once). */
  ranked: RankedResult[];
};

/** 1-based position of the first chunk from an expected page, or null if none was retrieved. */
export function firstHit(
  ranked: RankedResult[],
  expected: string[],
): { rank: number; score: number } | null {
  const index = ranked.findIndex((result) => expected.includes(result.path));
  if (index === -1) return null;
  return { rank: index + 1, score: ranked[index]!.score };
}

export type Summary = {
  answerable: number;
  unanswerable: number;
  hitRate: Record<number, number>;
  mrr: number;
  minScore: number;
  /** Answerable, but every retrieved score is below minScore: we'd wrongly say "I don't know". */
  answerableBelowThreshold: string[];
  /** Answerable, the correct chunk is in the top k but scores below minScore, so it's cut. */
  hitsCutByThreshold: string[];
  /** Unanswerable, but the best score passes minScore: chunks would reach the model. */
  unanswerablePassed: string[];
  /** Lowest score of a correct first hit (within the top `k`), if any. */
  lowestHitScore: number | null;
  /** Highest best-score among unanswerable questions, if any. */
  highestUnanswerableScore: number | null;
};

export function summarize(
  results: CaseResult[],
  options: { ks: number[]; k: number; minScore: number },
): Summary {
  const answerable = results.filter((r) => r.expected.length > 0);
  const unanswerable = results.filter((r) => r.expected.length === 0);
  const hits = answerable.map((r) => ({ result: r, hit: firstHit(r.ranked, r.expected) }));
  const topScore = (r: CaseResult) => r.ranked[0]?.score ?? -Infinity;
  const ratio = (n: number, of: number) => (of === 0 ? 0 : n / of);

  const hitRate: Record<number, number> = {};
  for (const k of options.ks) {
    hitRate[k] = ratio(
      hits.filter(({ hit }) => hit !== null && hit.rank <= k).length,
      answerable.length,
    );
  }
  const mrr = ratio(
    hits.reduce((sum, { hit }) => sum + (hit ? 1 / hit.rank : 0), 0),
    answerable.length,
  );

  const hitScores = hits
    .filter(({ hit }) => hit !== null && hit.rank <= options.k)
    .map(({ hit }) => hit!.score);
  const unanswerableScores = unanswerable.map(topScore).filter(Number.isFinite);

  return {
    answerable: answerable.length,
    unanswerable: unanswerable.length,
    hitRate,
    mrr,
    minScore: options.minScore,
    answerableBelowThreshold: answerable
      .filter((r) => topScore(r) < options.minScore)
      .map((r) => r.id),
    hitsCutByThreshold: hits
      .filter(
        ({ result, hit }) =>
          hit !== null &&
          hit.rank <= options.k &&
          hit.score < options.minScore &&
          topScore(result) >= options.minScore,
      )
      .map(({ result }) => result.id),
    unanswerablePassed: unanswerable
      .filter((r) => topScore(r) >= options.minScore)
      .map((r) => r.id),
    lowestHitScore: hitScores.length > 0 ? Math.min(...hitScores) : null,
    highestUnanswerableScore:
      unanswerableScores.length > 0 ? Math.max(...unanswerableScores) : null,
  };
}

/**
 * What the scores say about the threshold. If every correct hit outscores every
 * unanswerable question, any threshold in between separates them; otherwise there's an
 * overlap and some error either way is unavoidable at this k and model.
 */
export function thresholdAdvice(summary: Summary): string {
  const { lowestHitScore: low, highestUnanswerableScore: high } = summary;
  if (low === null || high === null) return "Not enough data to suggest a threshold.";
  if (high < low) {
    return `Separable: any minimum score between ${high.toFixed(3)} and ${low.toFixed(3)} keeps every hit and rejects every unanswerable question.`;
  }
  return `Overlap: an unanswerable question scored ${high.toFixed(3)}, above the weakest correct hit (${low.toFixed(3)}). No threshold gets both right; prefer the one that keeps hits, and rely on the prompt to refuse weak matches.`;
}

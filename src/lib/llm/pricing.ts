/**
 * Chat model prices in USD per 1M tokens, in one place. Checked against Anthropic's
 * pricing on 2026-12-29; prices change, so re-check before relying on cost reports.
 *
 * Four kinds of token, four rates:
 * - input: prompt tokens read normally.
 * - cacheWrite: prompt tokens stored in the prompt cache (5-minute cache: 1.25× input).
 * - cacheRead: prompt tokens served from the cache (a small fraction of input).
 * - output: generated tokens, including hidden thinking. Usually the dearest.
 *
 * Fallback models are listed too: when a safety check declines, the API can re-run the
 * request on another model, and that attempt is billed at *its* rates.
 */
export type ModelPrice = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export const LLM_PRICES: Record<string, ModelPrice> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  // Possible refusal-fallback targets.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
};

export type TokenCounts = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

/**
 * Cost of one call on one model, or null if we have no price for it. Returning null
 * (instead of throwing) matters: a missing price must never break a visitor's chat; the
 * logged row just shows the cost as unknown.
 */
export function llmCostUsd(model: string, tokens: TokenCounts): number | null {
  const price = LLM_PRICES[model];
  if (!price) return null;
  const perToken = (perMillion: number) => perMillion / 1_000_000;
  return (
    tokens.inputTokens * perToken(price.input) +
    tokens.outputTokens * perToken(price.output) +
    tokens.cacheReadTokens * perToken(price.cacheRead) +
    tokens.cacheWriteTokens * perToken(price.cacheWrite)
  );
}

/** Sums costs; any unknown (null) makes the total unknown rather than silently too low. */
export function sumCosts(costs: (number | null)[]): number | null {
  let total = 0;
  for (const cost of costs) {
    if (cost === null) return null;
    total += cost;
  }
  return total;
}

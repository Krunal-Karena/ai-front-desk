import type { TokenCounter } from "@/lib/ingestion/tokens";

/**
 * Groups texts into batches for the embeddings API.
 *
 * One request can carry many texts, which is far faster and cheaper on rate limits than
 * one request per chunk. But each request has caps (number of inputs, total tokens), so
 * a whole site's chunks are sent as several batches. Batches keep the original order, so
 * vector i always belongs to text i.
 *
 * Our token count is an estimate (~4 chars/token), so callers pass limits with headroom
 * below the real API caps.
 */
export type BatchLimits = { maxInputs: number; maxTokens: number };

export function batchTexts(
  texts: string[],
  countTokens: TokenCounter,
  limits: BatchLimits,
): string[][] {
  const batches: string[][] = [];
  let current: string[] = [];
  let currentTokens = 0;

  for (const text of texts) {
    const tokens = countTokens(text);
    const full = current.length >= limits.maxInputs || currentTokens + tokens > limits.maxTokens;
    if (current.length > 0 && full) {
      batches.push(current);
      current = [];
      currentTokens = 0;
    }
    // A single text over maxTokens still gets its own batch; the API will reject it if it
    // is really over the per-input limit, which the chunker's 800-token cap prevents.
    current.push(text);
    currentTokens += tokens;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

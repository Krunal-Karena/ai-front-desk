/**
 * Models read text as tokens: word pieces from a fixed vocabulary ("dentistry" might be
 * "dent" + "istry"). Limits and prices are counted in tokens, not characters.
 *
 * Every model family has its own tokenizer, so an exact count needs that model's
 * vocabulary. For sizing chunks we only need a good estimate: OpenAI's rule of thumb is
 * about 4 characters of English text per token. Chunk sizes are a target range anyway,
 * and the embedding input limit (~8k tokens) is ten times our chunk size.
 */

export type TokenCounter = (text: string) => number;

export const CHARS_PER_TOKEN = 4;

export const estimateTokens: TokenCounter = (text) =>
  text.length === 0 ? 0 : Math.ceil(text.length / CHARS_PER_TOKEN);

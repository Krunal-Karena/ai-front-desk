import { z } from "zod";
import { RETRIEVAL } from "./config";

/**
 * The inspect page's URL (`?q=…&k=…`) is user input like any other: parse it before
 * it reaches retrieval. Bad values fall back to defaults instead of erroring, since
 * it's a debug page and a hand-edited URL shouldn't break it.
 */

export const INSPECT_K_OPTIONS = [3, 5, 10, RETRIEVAL.maxK] as const;

const first = (value: unknown) => (Array.isArray(value) ? value[0] : value);

const schema = z.object({
  q: z.preprocess(first, z.string().trim().max(RETRIEVAL.maxQueryChars).catch("")).default(""),
  k: z
    .preprocess(first, z.coerce.number().int().min(1).max(RETRIEVAL.maxK).catch(RETRIEVAL.defaultK))
    .default(RETRIEVAL.defaultK),
});

export type InspectParams = { query: string; k: number };

export function parseInspectParams(
  searchParams: Record<string, string | string[] | undefined>,
): InspectParams {
  const { q, k } = schema.parse(searchParams);
  return { query: q, k };
}

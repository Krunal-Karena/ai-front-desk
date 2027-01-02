import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * One labelled question. `expected` lists the page paths that contain the answer (any one
 * of them counts as a hit). Empty means the site can't answer it, so the right outcome is
 * "no good match" (the assistant says it doesn't know).
 *
 * We label pages, not chunks: chunk boundaries move whenever the chunker changes, page
 * URLs don't, so the dataset stays valid while we tune chunking.
 */
export const retrievalCaseSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  question: z.string().min(1),
  expected: z.array(z.string().startsWith("/")),
  note: z.string().optional(),
});

export type RetrievalCase = z.infer<typeof retrievalCaseSchema>;

/** Reads the retrieval dataset. */
export function loadRetrievalCases(file: string): RetrievalCase[] {
  return loadJsonl(file, retrievalCaseSchema);
}

/**
 * Reads a JSONL file (one JSON object per line), validating each line with `schema`.
 * Fails loudly with the line number on a bad line or a duplicate `id`.
 */
export function loadJsonl<T extends { id: string }>(file: string, schema: z.ZodType<T>): T[] {
  const cases: T[] = [];
  const ids = new Set<string>();
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      if (line.trim() === "") return;
      let json: unknown;
      try {
        json = JSON.parse(line);
      } catch {
        throw new Error(`${file}:${i + 1}: not valid JSON`);
      }
      const parsed = schema.safeParse(json);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(
          `${file}:${i + 1}: ${issue?.path.join(".") || "line"}: ${issue?.message ?? "invalid"}`,
        );
      }
      if (ids.has(parsed.data.id))
        throw new Error(`${file}:${i + 1}: duplicate id ${parsed.data.id}`);
      ids.add(parsed.data.id);
      cases.push(parsed.data);
    });
  return cases;
}

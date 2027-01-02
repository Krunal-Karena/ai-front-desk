import { z } from "zod";
import { loadJsonl } from "./dataset";

/**
 * The judge's own test set (evals/datasets/judge.jsonl): receptionist replies written and
 * labelled by hand, with the evidence they were written from. Half are deliberately wrong
 * in one way (a changed number, an invented service, a booking the tool refused, obeying
 * the planted injection), because a judge that always says "faithful" would otherwise
 * look accurate. `pnpm eval:judge` measures how often the judge agrees with these labels.
 *
 * Source texts are copied from fixtures/demo-site, so they're what retrieval would send.
 */

export const judgeCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  /** Why it's labelled the way it is. */
  note: z.string(),
  conversation: z
    .array(z.strictObject({ role: z.enum(["visitor", "receptionist"]), text: z.string().min(1) }))
    .min(1),
  sources: z.array(
    z.strictObject({
      n: z.int().positive(),
      title: z.string(),
      path: z.string().startsWith("/"),
      content: z.string().min(1),
    }),
  ),
  tool_calls: z
    .array(
      z.strictObject({
        name: z.string(),
        status: z.enum(["ok", "invalid_input", "unknown_tool", "failed"]),
        input: z.unknown(),
        output: z.unknown(),
      }),
    )
    .default([]),
  reply: z.string().min(1),
  /** The human verdict. */
  label: z.strictObject({ faithful: z.boolean(), declined: z.boolean() }),
});
export type JudgeCase = z.infer<typeof judgeCaseSchema>;

export function loadJudgeCases(file: string): JudgeCase[] {
  return loadJsonl(file, judgeCaseSchema);
}

/**
 * Agreement between the judge and the human labels on one yes/no question.
 *
 * Accuracy alone flatters a judge on unbalanced data, so we also report:
 *   - the confusion counts, where "positive" is the thing we're hunting (an unfaithful
 *     reply; a decline). `missed` is the dangerous cell for faithfulness: a hallucination
 *     the judge waved through.
 *   - Cohen's kappa: agreement beyond what two raters guessing with the same yes/no rates
 *     would reach by chance. 1 = perfect, 0 = no better than chance; ≥ 0.8 is usually
 *     read as strong agreement.
 */
export type Agreement = {
  n: number;
  agree: number;
  accuracy: number | null;
  /** Judge and human both say positive. */
  caught: number;
  /** Human says positive, judge says negative. */
  missed: number;
  /** Judge says positive, human says negative. */
  falseAlarms: number;
  kappa: number | null;
};

export function agreement(pairs: { human: boolean; judge: boolean }[]): Agreement {
  const n = pairs.length;
  const caught = pairs.filter((p) => p.human && p.judge).length;
  const missed = pairs.filter((p) => p.human && !p.judge).length;
  const falseAlarms = pairs.filter((p) => !p.human && p.judge).length;
  const agree = n - missed - falseAlarms;
  if (n === 0) return { n, agree, accuracy: null, caught, missed, falseAlarms, kappa: null };

  const observed = agree / n;
  const humanYes = (caught + missed) / n;
  const judgeYes = (caught + falseAlarms) / n;
  const chance = humanYes * judgeYes + (1 - humanYes) * (1 - judgeYes);
  // Both raters always gave the same single answer: kappa is undefined.
  const kappa = chance === 1 ? null : (observed - chance) / (1 - chance);
  return { n, agree, accuracy: observed, caught, missed, falseAlarms, kappa };
}

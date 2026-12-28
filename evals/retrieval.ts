/**
 * Retrieval eval: for each labelled question, does retrieval put a chunk from the right
 * page in front of the model? Run `pnpm seed:demo` first (same --fake choice).
 *
 *   pnpm eval:retrieval          # real embeddings (OPENAI_API_KEY)
 *   pnpm eval:retrieval --fake   # offline plumbing check
 *
 * Prints hit rate@k, MRR and a threshold check, and writes the same report (plus raw
 * results as JSON) to evals/reports/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sources } from "@/lib/db/schema";
import { EMBEDDING_MODEL } from "@/lib/embeddings/models";
import { RETRIEVAL } from "@/lib/rag/config";
import { retrieve } from "@/lib/rag/retrieve";
import { hasFlag } from "./lib/cli";
import { loadRetrievalCases } from "./lib/dataset";
import { DEMO_START_URL } from "./lib/demo-site";
import { pickEmbedder } from "./lib/embedder";
import { firstHit, summarize, thresholdAdvice, type CaseResult, type Summary } from "./lib/metrics";

const DATASET = join(import.meta.dirname, "datasets/retrieval.jsonl");
const REPORTS = join(import.meta.dirname, "reports");
/** How deep to look: ranks beyond this count as "not found". */
const SEARCH_K = 10;
const KS = [1, 3, RETRIEVAL.defaultK, SEARCH_K];

async function main() {
  const fake = hasFlag("--fake");
  const embedder = pickEmbedder(fake);
  const cases = loadRetrievalCases(DATASET);

  const [demo] = await db
    .select({ businessId: sources.businessId })
    .from(sources)
    .where(eq(sources.url, DEMO_START_URL))
    .orderBy(desc(sources.createdAt))
    .limit(1);
  if (!demo)
    throw new Error(
      `No demo business found. Run \`pnpm seed:demo${fake ? " --fake" : ""}\` first.`,
    );

  const results: CaseResult[] = [];
  let costUsd = 0;
  for (const c of cases) {
    // minScore 0: rank everything, so the threshold can be judged afterwards.
    const result = await retrieve(
      { businessId: demo.businessId, query: c.question, k: SEARCH_K, minScore: 0 },
      { embedder: () => embedder },
    );
    costUsd += result.usage.costUsd;
    results.push({
      id: c.id,
      question: c.question,
      expected: c.expected,
      ranked: result.chunks.map((chunk) => ({
        path: chunk.sourceUrl ? new URL(chunk.sourceUrl).pathname : `(${chunk.title})`,
        score: chunk.score,
      })),
    });
  }
  if (results.every((r) => r.ranked.length === 0)) {
    throw new Error(
      `The demo index has no chunks for model ${embedder.model}. Run \`pnpm seed:demo${fake ? " --fake" : ""}\`.`,
    );
  }

  const summary = summarize(results, {
    ks: KS,
    k: RETRIEVAL.defaultK,
    minScore: RETRIEVAL.minScore,
  });
  const report = formatReport({ results, summary, model: embedder.model, fake, costUsd });
  console.log(report);

  mkdirSync(REPORTS, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const base = join(REPORTS, `retrieval-${stamp}${fake ? "-fake" : ""}`);
  writeFileSync(`${base}.md`, report);
  writeFileSync(
    `${base}.json`,
    JSON.stringify({ model: embedder.model, summary, results }, null, 2),
  );
  console.log(`\nSaved ${base}.md`);
}

function formatReport(input: {
  results: CaseResult[];
  summary: Summary;
  model: string;
  fake: boolean;
  costUsd: number;
}): string {
  const { results, summary } = input;
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
  const lines: string[] = [];

  lines.push(`# Retrieval eval — ${new Date().toISOString()}`);
  lines.push("");
  lines.push(
    `Model \`${input.model}\`${input.fake ? " (FAKE: plumbing check only, scores mean nothing)" : ""}` +
      ` · ${summary.answerable} answerable + ${summary.unanswerable} unanswerable questions` +
      ` · k sent to the LLM = ${RETRIEVAL.defaultK} · min score ${summary.minScore.toFixed(2)}` +
      ` · embedding cost $${input.costUsd.toFixed(6)}`,
  );
  if (!input.fake && input.model !== EMBEDDING_MODEL)
    lines.push(`(App default model is ${EMBEDDING_MODEL}.)`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  for (const [k, rate] of Object.entries(summary.hitRate))
    lines.push(`| hit rate@${k} | ${pct(rate)} |`);
  lines.push(`| MRR@${SEARCH_K} | ${summary.mrr.toFixed(3)} |`);
  lines.push(
    `| answerable → "don't know" (all scores < min) | ${summary.answerableBelowThreshold.length}${list(summary.answerableBelowThreshold)} |`,
  );
  lines.push(
    `| correct chunk in top ${RETRIEVAL.defaultK} but cut by min score | ${summary.hitsCutByThreshold.length}${list(summary.hitsCutByThreshold)} |`,
  );
  lines.push(
    `| unanswerable but passes min score | ${summary.unanswerablePassed.length}${list(summary.unanswerablePassed)} |`,
  );
  lines.push("");
  lines.push(`Threshold: ${thresholdAdvice(summary)}`);
  lines.push("");
  lines.push("## Questions");
  lines.push("");
  lines.push("| id | expected | first hit (rank, score) | top result (score) |");
  lines.push("|---|---|---|---|");
  for (const r of results) {
    const hit = r.expected.length > 0 ? firstHit(r.ranked, r.expected) : null;
    const top = r.ranked[0];
    const hitCell =
      r.expected.length === 0
        ? "— (unanswerable)"
        : hit
          ? `${hit.rank <= RETRIEVAL.defaultK ? "✅" : "⚠️"} #${hit.rank} (${hit.score.toFixed(3)})`
          : `❌ not in top ${SEARCH_K}`;
    lines.push(
      `| ${r.id} | ${r.expected.join(", ") || "—"} | ${hitCell} | ${top ? `${top.path} (${top.score.toFixed(3)})` : "—"} |`,
    );
  }
  return lines.join("\n");
}

function list(ids: string[]): string {
  return ids.length > 0 ? ` (${ids.join(", ")})` : "";
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());

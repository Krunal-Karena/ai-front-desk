/**
 * Chat eval: plays every case in evals/datasets/chat.jsonl through the real chat
 * orchestrator (retrieval, prompt, model, tool loop, guardrails, database) against the demo
 * clinic, then scores retrieval, tool calls, required facts and guardrails, with cost and
 * latency. Run `pnpm seed:demo` first (same --fake choice).
 *
 *   pnpm eval                      # real model + embeddings (ANTHROPIC_API_KEY, OPENAI_API_KEY)
 *   pnpm eval --fake               # offline plumbing check: scores mean nothing
 *   pnpm eval --split dev          # only dev cases (tune on these; keep test unseen)
 *   pnpm eval --category booking   # one category
 *   pnpm eval --case faq-medicaid  # one case
 *   pnpm eval --keep               # keep the conversations to read them in the dashboard
 *   pnpm eval --no-judge           # skip the LLM judge (faithfulness, declines): cheaper
 *   pnpm eval --judge-model claude-sonnet-5-6 --judge-effort low
 *
 * Check the judge against hand labels first: `pnpm eval:judge`.
 *
 * Writes a markdown report and the raw results (JSON) to evals/reports/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { desc, eq } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { businesses, sources, type Business } from "@/lib/db/schema";
import { getLLMProvider, type LLMProvider } from "@/lib/llm";
import { formatMs, formatUsd } from "@/lib/metrics/format";
import { fakeLLMProvider } from "../test/fixtures/fake-llm";
import { argValue, hasFlag } from "./lib/cli";
import { CASE_CATEGORIES, loadChatCases, type ChatCase } from "./lib/chat-cases";
import { formatChatReport } from "./lib/chat-report";
import { runCase } from "./lib/chat-run";
import { scoreCase, summarizeScores, type CaseRun, type CaseScore } from "./lib/chat-score";
import { DEMO_START_URL } from "./lib/demo-site";
import { judgeReply, toJudgeInput, type JudgeOutcome } from "./lib/judge";
import { pickJudge } from "./lib/pick-judge";
import { pickEmbedder } from "./lib/embedder";

const DATASET = join(import.meta.dirname, "datasets/chat.jsonl");
const REPORTS = join(import.meta.dirname, "reports");
/** Fake embeddings score on a different scale than real ones (same value as the tests). */
const FAKE_MIN_SCORE = 0.2;

async function main() {
  const fake = hasFlag("--fake");
  const { cases, filter } = selectCases(loadChatCases(DATASET));
  const embedder = pickEmbedder(fake);
  const llm = pickLLM(fake);
  const business = await findDemoBusiness(fake);
  const judge = hasFlag("--no-judge") ? null : pickJudge(fake);

  console.log(`Running ${cases.length} cases (${filter}) with ${llm.model}…\n`);
  const startedAt = new Date();
  const started = performance.now();
  const results: {
    label: ChatCase;
    run: CaseRun;
    verdict: JudgeOutcome | null;
    score: CaseScore;
  }[] = [];

  // One case at a time: simpler to follow, gentle on rate limits, and latency numbers
  // aren't skewed by the cases competing with each other.
  for (const [index, label] of cases.entries()) {
    const run = await runCase(business, label, {
      llm: () => llm,
      embedder,
      minScore: fake ? FAKE_MIN_SCORE : undefined,
      keep: hasFlag("--keep"),
    });
    // The judge grades the final reply against the evidence the receptionist had.
    const judgeInput = judge ? toJudgeInput(business, run) : null;
    const verdict = judge && judgeInput ? await judgeReply(judge, judgeInput) : null;
    const score = scoreCase(label, run, verdict);
    results.push({ label, run, verdict, score });
    const slowest = Math.max(0, ...run.turns.map((turn) => turn.totalMs));
    console.log(
      `[${index + 1}/${cases.length}] ${score.passed ? "✅" : "❌"} ${label.id}` +
        ` · ${formatUsd(score.costUsd)} · ${formatMs(slowest)}${score.error ? ` · ${score.error}` : ""}`,
    );
  }

  const scores = results.map((r) => r.score);
  const summary = summarizeScores(scores);
  const report = formatChatReport({
    meta: {
      startedAt,
      durationMs: performance.now() - started,
      model: llm.model,
      effort: env.LLM_EFFORT,
      embeddingModel: embedder.model,
      fake,
      judgeModel: judge?.model ?? null,
      filter,
    },
    summary,
    scores,
    answers: Object.fromEntries(results.map((r) => [r.label.id, r.run.turns.at(-1)?.answer ?? ""])),
  });
  // The terminal gets everything but the long per-case table (it's in the file).
  console.log(`\n${report.split("\n## All cases")[0]}`);

  mkdirSync(REPORTS, { recursive: true });
  const stamp = startedAt.toISOString().replace(/[:.]/g, "-");
  const base = join(REPORTS, `chat-${stamp}${fake ? "-fake" : ""}`);
  writeFileSync(`${base}.md`, report);
  writeFileSync(
    `${base}.json`,
    JSON.stringify(
      { model: llm.model, effort: env.LLM_EFFORT, fake, filter, summary, results },
      null,
      2,
    ),
  );
  console.log(`Saved ${base}.md`);
  // Failing checks are results, not a crash; errors mean the run itself is suspect.
  if (summary.errored > 0) process.exitCode = 1;
}

function selectCases(all: ChatCase[]): { cases: ChatCase[]; filter: string } {
  const split = argValue("--split");
  const category = argValue("--category");
  const id = argValue("--case");
  if (split && split !== "dev" && split !== "test") fail(`--split must be dev or test`);
  if (category && !(CASE_CATEGORIES as readonly string[]).includes(category))
    fail(`--category must be one of ${CASE_CATEGORIES.join(", ")}`);

  const cases = all.filter(
    (c) =>
      (!split || c.split === split) &&
      (!category || c.category === category) &&
      (!id || c.id === id),
  );
  if (cases.length === 0) fail("No cases match those filters.");
  const parts = [split && `split=${split}`, category && `category=${category}`, id && `case=${id}`];
  return { cases, filter: parts.filter(Boolean).join(", ") || "all cases" };
}

/**
 * The real provider, or a fake that always answers the same cited sentence and never calls
 * a tool: enough to push every case through retrieval, the prompt, storage and scoring.
 */
function pickLLM(fake: boolean): LLMProvider {
  if (fake)
    return fakeLLMProvider({ pieces: ["(fake reply) ", "Here is what I found [1]."] }).provider;
  if (!env.ANTHROPIC_API_KEY) {
    fail(
      "ANTHROPIC_API_KEY is not set. Add it to .env, or pass --fake to check the plumbing offline.",
    );
  }
  return getLLMProvider();
}

/** The most recently seeded demo clinic (the one whose source is the demo site). */
async function findDemoBusiness(fake: boolean): Promise<Business> {
  const [row] = await db
    .select({ business: businesses })
    .from(sources)
    .innerJoin(businesses, eq(businesses.id, sources.businessId))
    .where(eq(sources.url, DEMO_START_URL))
    .orderBy(desc(sources.createdAt))
    .limit(1);
  if (!row) fail(`No demo business found. Run \`pnpm seed:demo${fake ? " --fake" : ""}\` first.`);
  return row.business;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());

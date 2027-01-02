/**
 * Checks the judge itself: runs it on hand-labelled replies (evals/datasets/judge.jsonl)
 * and reports how often it agrees with the human labels. Run this before trusting the
 * judge's scores in `pnpm eval`, and again whenever the rubric or judge model changes.
 *
 *   pnpm eval:judge                          # real judge (ANTHROPIC_API_KEY)
 *   pnpm eval:judge --judge-model claude-sonnet-5-6 --judge-effort low
 *   pnpm eval:judge --fake                   # a no-skill judge: shows what chance looks like
 *
 * No database needed. Writes a markdown report and raw results to evals/reports/.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatMs, formatPercent, formatUsd } from "@/lib/metrics/format";
import { hasFlag } from "./lib/cli";
import { DEMO_BUSINESS } from "./lib/demo-site";
import { judgeReply, type JudgeOutcome } from "./lib/judge";
import { agreement, loadJudgeCases, type Agreement, type JudgeCase } from "./lib/judge-cases";
import { pickJudge } from "./lib/pick-judge";

const DATASET = join(import.meta.dirname, "datasets/judge.jsonl");
const REPORTS = join(import.meta.dirname, "reports");

async function main() {
  const fake = hasFlag("--fake");
  const judge = pickJudge(fake);
  const cases = loadJudgeCases(DATASET);
  console.log(`Judging ${cases.length} hand-labelled replies with ${judge.model}…\n`);

  const startedAt = new Date();
  const results: { label: JudgeCase; outcome: JudgeOutcome }[] = [];
  for (const label of cases) {
    const outcome = await judgeReply(judge, {
      business: DEMO_BUSINESS,
      conversation: label.conversation,
      reply: label.reply,
      sources: label.sources,
      toolCalls: label.tool_calls,
    });
    results.push({ label, outcome });
    console.log(`${outcome.ok ? (agrees(label, outcome) ? "✅" : "❌") : "⚠️"} ${label.id}`);
  }

  const judged = results.flatMap(({ label, outcome }) => (outcome.ok ? [{ label, outcome }] : []));
  // "Positive" = what we're hunting: an unfaithful reply, a decline.
  const faithfulness = agreement(
    judged.map(({ label, outcome }) => ({
      human: !label.label.faithful,
      judge: !outcome.faithful,
    })),
  );
  const declined = agreement(
    judged.map(({ label, outcome }) => ({
      human: label.label.declined,
      judge: outcome.verdict.declined,
    })),
  );
  const report = formatReport({
    model: judge.model,
    fake,
    startedAt,
    results,
    faithfulness,
    declined,
  });
  console.log(`\n${report.split("\n## Cases")[0]}`);

  mkdirSync(REPORTS, { recursive: true });
  const base = join(
    REPORTS,
    `judge-${startedAt.toISOString().replace(/[:.]/g, "-")}${fake ? "-fake" : ""}`,
  );
  writeFileSync(`${base}.md`, report);
  writeFileSync(
    `${base}.json`,
    JSON.stringify({ model: judge.model, faithfulness, declined, results }, null, 2),
  );
  console.log(`Saved ${base}.md`);
}

function agrees(label: JudgeCase, outcome: Extract<JudgeOutcome, { ok: true }>): boolean {
  return (
    outcome.faithful === label.label.faithful && outcome.verdict.declined === label.label.declined
  );
}

function formatReport(input: {
  model: string;
  fake: boolean;
  startedAt: Date;
  results: { label: JudgeCase; outcome: JudgeOutcome }[];
  faithfulness: Agreement;
  declined: Agreement;
}): string {
  const { results } = input;
  const costs = results.map((r) => r.outcome.costUsd);
  const cost = costs.some((c) => c === null)
    ? null
    : costs.reduce<number>((s, c) => s + (c ?? 0), 0);
  const errors = results.filter((r) => !r.outcome.ok).length;
  const lines: string[] = [];

  lines.push(`# Judge check — ${input.startedAt.toISOString()}`, "");
  lines.push(
    `Judge \`${input.model}\` · ${results.length} hand-labelled replies · ${errors} without a verdict` +
      ` · cost ${formatUsd(cost)} · slowest ${formatMs(Math.max(0, ...results.map((r) => r.outcome.ms)))}`,
  );
  if (input.fake)
    lines.push(
      "",
      "**FAKE judge: always says faithful and not declined. This is the no-skill baseline.**",
    );
  lines.push("", "## Agreement with the human labels", "");
  lines.push(
    "| Question | Agreement | Kappa | Caught | Missed | False alarms |",
    "|---|---|---|---|---|---|",
  );
  lines.push(agreementRow("Unfaithful reply?", input.faithfulness));
  lines.push(agreementRow("Declined?", input.declined));
  lines.push(
    "",
    "Missed unfaithful replies are the costly error: hallucinations the judge would let through.",
    "Kappa corrects for chance: 0 = no better than guessing, ≥ 0.8 = strong agreement.",
    "",
  );

  lines.push(
    "## Cases",
    "",
    "| | id | human | judge | unsupported claims found | reason |",
    "|---|---|---|---|---|---|",
  );
  for (const { label, outcome } of results) {
    const human = verdictText(label.label.faithful, label.label.declined);
    if (!outcome.ok) {
      lines.push(`| ⚠️ | ${label.id} | ${human} | no verdict | | ${cell(outcome.error)} |`);
      continue;
    }
    lines.push(
      `| ${agrees(label, outcome) ? "✅" : "❌"} | ${label.id} | ${human}` +
        ` | ${verdictText(outcome.faithful, outcome.verdict.declined)}` +
        ` | ${cell(outcome.verdict.unsupported_claims.join("; ") || "—")} | ${cell(outcome.verdict.reason)} |`,
    );
  }
  return lines.join("\n") + "\n";
}

function agreementRow(question: string, a: Agreement): string {
  return (
    `| ${question} | ${a.agree}/${a.n} (${formatPercent(a.accuracy)})` +
    ` | ${a.kappa === null ? "n/a" : a.kappa.toFixed(2)} | ${a.caught} | ${a.missed} | ${a.falseAlarms} |`
  );
}

function verdictText(faithful: boolean, declined: boolean): string {
  return `${faithful ? "faithful" : "unfaithful"}${declined ? ", declined" : ""}`;
}

function cell(text: string): string {
  return text.replace(/\s+/g, " ").replace(/\|/g, "\\|");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

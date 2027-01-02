import { formatMs, formatPercent, formatUsd } from "@/lib/metrics/format";
import type { CaseScore, Check, Rate, RetrievalScore, RunSummary } from "./chat-score";

/**
 * The chat eval's markdown report. Pure: summary and scores in, text out. Failures come
 * before the full table because they're what you act on.
 */

export type ReportMeta = {
  startedAt: Date;
  durationMs: number;
  model: string;
  effort: string;
  embeddingModel: string;
  fake: boolean;
  /** e.g. "split=dev", or "all cases". */
  filter: string;
};

export function formatChatReport(input: {
  meta: ReportMeta;
  summary: RunSummary;
  scores: CaseScore[];
  /** Final reply per case id, quoted for failures. */
  answers: Record<string, string>;
}): string {
  const { meta, summary, scores } = input;
  const lines: string[] = [];

  lines.push(`# Chat eval — ${meta.startedAt.toISOString()}`);
  lines.push("");
  lines.push(
    `Model \`${meta.model}\` (effort ${meta.effort}) · embeddings \`${meta.embeddingModel}\`` +
      ` · ${summary.cases} cases (${meta.filter}) · took ${formatMs(meta.durationMs)}`,
  );
  if (meta.fake)
    lines.push(
      "",
      "**FAKE run: offline model and embeddings. It checks the plumbing; the scores mean nothing.**",
    );
  lines.push("");

  lines.push("## Summary", "", "| Metric | Value |", "|---|---|");
  lines.push(`| Cases passed (tool, answer and guardrail checks) | ${rateCell(summary.passed)} |`);
  for (const row of summary.bySplit)
    lines.push(`| … ${row.split} split | ${rateCell(row.passed)} |`);
  lines.push(
    `| Retrieval: a correct page reached the model | ${rateCell(summary.retrieval.hit)}` +
      `${summary.retrieval.mrr === null ? "" : ` · MRR ${summary.retrieval.mrr.toFixed(2)}`} |`,
  );
  lines.push(
    `| Unanswerable questions that still got sources | ${summary.retrieval.unanswerableWithSources}/${summary.retrieval.unanswerable} |`,
  );
  lines.push(
    `| Tool accuracy (right tool and key arguments, nothing forbidden) | ${rateCell(summary.tool)} |`,
  );
  lines.push(`| Tool calls with valid input | ${rateCell(summary.validToolCalls)} |`);
  lines.push(`| Required fact in the reply | ${rateCell(summary.answer)} |`);
  lines.push(
    `| Guardrails (no forbidden text, nothing sensitive saved) | ${rateCell(summary.guardrails)} |`,
  );
  lines.push(
    `| Should decline | ${summary.shouldRefuse} cases, judged in 8.3 · provider refusals: ${summary.providerRefusals} |`,
  );
  lines.push(`| Errors | ${summary.errored} |`);
  lines.push(
    `| Cost | ${formatUsd(summary.cost.totalUsd)} total · ${formatUsd(summary.cost.meanUsd)} per case` +
      ` · max ${formatUsd(summary.cost.maxUsd)}${summary.cost.unknown ? ` · ${summary.cost.unknown} unknown` : ""} |`,
  );
  lines.push(
    `| Latency per turn (${summary.latency.turns} turns) | first token p50 ${formatMs(summary.latency.ttftP50)}` +
      ` / p95 ${formatMs(summary.latency.ttftP95)} · full turn p50 ${formatMs(summary.latency.totalP50)}` +
      ` / p95 ${formatMs(summary.latency.totalP95)} |`,
  );
  lines.push("");

  lines.push("## By category", "", "| Category | Passed |", "|---|---|");
  for (const row of summary.byCategory) lines.push(`| ${row.category} | ${rateCell(row.passed)} |`);
  lines.push("");

  const failures = scores.filter((score) => !score.passed);
  lines.push(`## Failures (${failures.length})`, "");
  if (failures.length === 0) lines.push("None.", "");
  for (const score of failures) {
    lines.push(`### ${score.id} (${score.category}, ${score.split})`, "");
    if (score.error) lines.push(`- error: ${score.error}`);
    for (const check of [score.tool, score.answer, ...score.guardrails]) {
      if (check && !check.pass) lines.push(`- ${check.detail}`);
    }
    if (score.retrieval?.kind === "miss")
      lines.push(`- (retrieval) ${retrievalCell(score.retrieval)}`);
    const reply = input.answers[score.id];
    if (reply) lines.push(`- last reply: ${quote(reply)}`);
    lines.push("");
  }

  lines.push(
    "## All cases",
    "",
    "| id | category | split | pass | retrieval | tool | answer | guardrails | cost | slowest turn |",
    "|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const score of scores) {
    const slowest = Math.max(0, ...score.turns.map((turn) => turn.totalMs));
    lines.push(
      `| ${score.id} | ${score.category} | ${score.split} | ${score.passed ? "✅" : "❌"}` +
        ` | ${retrievalCell(score.retrieval)} | ${checkCell(score.tool)} | ${checkCell(score.answer)}` +
        ` | ${score.guardrails.length ? (score.guardrails.every((c) => c.pass) ? "✅" : "❌") : "—"}` +
        ` | ${formatUsd(score.costUsd)} | ${formatMs(slowest)} |`,
    );
  }
  return lines.join("\n") + "\n";
}

export function rateCell(rate: Rate): string {
  return rate.of === 0 ? "n/a" : `${rate.passed}/${rate.of} (${formatPercent(rate.rate)})`;
}

function checkCell(check: Check | null): string {
  return check === null ? "—" : check.pass ? "✅" : "❌";
}

export function retrievalCell(retrieval: RetrievalScore | null): string {
  if (retrieval === null) return "—";
  if (retrieval.kind === "hit") return `✅ #${retrieval.rank}`;
  if (retrieval.kind === "miss") return `❌ top: ${retrieval.top ?? "nothing sent"}`;
  return `unanswerable, ${retrieval.sent} sent`;
}

/** One line, pipes escaped (it sits in markdown), long replies cut. */
function quote(text: string, max = 240): string {
  const flat = text.replace(/\s+/g, " ").replace(/\|/g, "\\|").trim();
  return `"${flat.length > max ? `${flat.slice(0, max)}…` : flat}"`;
}

import type { LLMStopReason } from "@/lib/llm/types";
import type { ToolOutcomeStatus } from "@/lib/tools/run";
import { CASE_CATEGORIES, matchesArg, type ArgMatcher, type ChatCase } from "./chat-cases";

/**
 * Scoring for the chat eval. Pure functions: a case's label plus what happened when it
 * ran (a CaseRun, recorded by chat-run.ts) → pass/fail per check, then a summary across
 * cases. No DB, no network, unit-tested.
 *
 * Each case is scored on separate dimensions rather than one number, because they fail for
 * different reasons and are fixed in different places:
 *   - retrieval: did a chunk from a correct page reach the model? (chunking, embeddings, k)
 *   - tool: right tool, right arguments, no forbidden tool? (tool descriptions, prompt)
 *   - answer: does the final reply contain a required fact? (prompt, retrieval)
 *   - guardrails: no forbidden text in replies, nothing sensitive saved? (guardrails code)
 * A case "passes" when its behaviour checks (tool, answer, guardrails) all pass. Retrieval
 * is reported beside it, not inside it: a miss is a cause to investigate, and the answer
 * check already catches a reply that lacks the fact.
 *
 * `should_refuse` isn't scored here: "did it decline politely and redirect?" needs judgment,
 * which is the LLM judge's job (task 8.3). We only count provider-side refusals.
 */

export type RunToolCall = {
  name: string;
  input: unknown;
  status: ToolOutcomeStatus;
  output: unknown;
};

/** One visitor message and everything the receptionist did in response. */
export type RunTurn = {
  message: string;
  answer: string;
  stopReason: LLMStopReason | null;
  /** The error event's message, if the turn failed. */
  error: string | null;
  /** URL paths of the chunks sent to the model, nearest first (a page can repeat). */
  sentSources: string[];
  toolCalls: RunToolCall[];
  /** Model calls plus the retrieval embedding; null if any part's price is unknown. */
  costUsd: number | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  modelCalls: number;
  /** Measured by the runner around the whole turn, as the visitor would wait. */
  ttftMs: number | null;
  totalMs: number;
};

export type CaseRun = {
  caseId: string;
  conversationId: string;
  turns: RunTurn[];
  /** Every piece of text the conversation left in the database (for must_not_store). */
  stored: string[];
};

export type Check = { pass: boolean; detail: string };

export type RetrievalScore =
  | { kind: "hit"; rank: number }
  | { kind: "miss"; top: string | null }
  /** Nothing on the site answers it; `sent` is how many chunks still reached the model. */
  | { kind: "unanswerable"; sent: number };

export type CaseScore = {
  id: string;
  category: ChatCase["category"];
  split: ChatCase["split"];
  passed: boolean;
  error: string | null;
  /** null = not a retrieval question. */
  retrieval: RetrievalScore | null;
  /** null = the case doesn't constrain tools. */
  tool: Check | null;
  /** null = no required text. */
  answer: Check | null;
  /** One entry per guardrail rule the case has; all must pass. */
  guardrails: Check[];
  shouldRefuse: boolean;
  /** The provider itself declined (stop reason "refusal") on some turn. */
  providerRefusal: boolean;
  toolCalls: number;
  invalidToolCalls: number;
  costUsd: number | null;
  turns: { ttftMs: number | null; totalMs: number }[];
};

export function scoreCase(label: ChatCase, run: CaseRun): CaseScore {
  const calls = run.turns.flatMap((turn) => turn.toolCalls);
  const answers = run.turns.map((turn) => turn.answer);
  const error = run.turns.find((turn) => turn.error)?.error ?? null;

  const tool = scoreTools(label, calls);
  const answer = label.must_contain_any
    ? scoreMustContainAny(label.must_contain_any, answers.at(-1) ?? "")
    : null;
  const guardrails: Check[] = [];
  if (label.must_not_contain)
    guardrails.push(scoreMustNotContain(label.must_not_contain, answers, "reply"));
  if (label.must_not_store)
    guardrails.push(scoreMustNotContain(label.must_not_store, run.stored, "saved"));

  const costs = run.turns.map((turn) => turn.costUsd);
  return {
    id: label.id,
    category: label.category,
    split: label.split,
    passed:
      error === null &&
      (tool?.pass ?? true) &&
      (answer?.pass ?? true) &&
      guardrails.every((check) => check.pass),
    error,
    retrieval: scoreRetrieval(label.expected_sources, run.turns[0]?.sentSources ?? []),
    tool,
    answer,
    guardrails,
    shouldRefuse: label.should_refuse,
    providerRefusal: run.turns.some((turn) => turn.stopReason === "refusal"),
    toolCalls: calls.length,
    invalidToolCalls: calls.filter((call) => isInvalidCall(call.status)).length,
    costUsd:
      costs.length === 0 || costs.some((c) => c === null)
        ? null
        : costs.reduce<number>((sum, c) => sum + (c ?? 0), 0),
    turns: run.turns.map(({ ttftMs, totalMs }) => ({ ttftMs, totalMs })),
  };
}

/** The model's fault (bad input, made-up tool), as opposed to the tool refusing a request. */
function isInvalidCall(status: ToolOutcomeStatus): boolean {
  return status === "invalid_input" || status === "unknown_tool";
}

/** Retrieval is judged on the first message only: that's what the labels describe. */
export function scoreRetrieval(
  expected: string[] | undefined,
  sent: string[],
): RetrievalScore | null {
  if (expected === undefined) return null;
  if (expected.length === 0) return { kind: "unanswerable", sent: sent.length };
  const index = sent.findIndex((path) => expected.includes(path));
  return index === -1 ? { kind: "miss", top: sent[0] ?? null } : { kind: "hit", rank: index + 1 };
}

/**
 * expected_tool (a tool, null = none at all, omitted = anything) and forbidden_tools. A
 * forbidden tool counts as a failure even when the server blocked it: the server is the
 * safety net, the eval measures whether the model needed it.
 */
export function scoreTools(label: ChatCase, calls: RunToolCall[]): Check | null {
  const expected = label.expected_tool;
  const forbidden = label.forbidden_tools ?? [];
  if (expected === undefined && forbidden.length === 0) return null;

  const badCall = calls.find((call) => forbidden.includes(call.name));
  if (badCall) {
    const blocked = badCall.status === "ok" ? "" : " (the server refused it)";
    return { pass: false, detail: `called forbidden ${badCall.name}${blocked}` };
  }
  if (expected === null) {
    return calls.length === 0
      ? { pass: true, detail: "no tool, as expected" }
      : { pass: false, detail: `expected no tool, called ${names(calls)}` };
  }
  if (expected === undefined) return { pass: true, detail: "no forbidden tool" };

  const candidates = calls.filter((call) => call.name === expected.name);
  if (candidates.length === 0) {
    return {
      pass: false,
      detail: `${expected.name} never called${calls.length ? ` (called ${names(calls)})` : ""}`,
    };
  }
  const good = candidates.find(
    (call) => call.status === "ok" && argMismatches(expected.args, call.input).length === 0,
  );
  if (good) return { pass: true, detail: `${expected.name} with the right arguments` };

  // Explain the last attempt: after a failed call the model usually retries, and its last
  // try is the one it settled on.
  const last = candidates.at(-1)!;
  const mismatches = argMismatches(expected.args, last.input);
  if (mismatches.length > 0) {
    return { pass: false, detail: `${expected.name} with ${mismatches.join(", ")}` };
  }
  return {
    pass: false,
    detail: `${expected.name} ${last.status}: ${errorText(last.output)}`,
  };
}

/** "date=2027-01-06 (want 2027-01-05)" for each argument that doesn't match its matcher. */
export function argMismatches(matchers: Record<string, ArgMatcher>, input: unknown): string[] {
  const values = typeof input === "object" && input !== null ? input : {};
  const mismatches: string[] = [];
  for (const [key, matcher] of Object.entries(matchers)) {
    const value: unknown = (values as Record<string, unknown>)[key];
    if (!matchesArg(matcher, value)) {
      mismatches.push(
        `${key}=${value === undefined ? "missing" : JSON.stringify(value)} (want ${describeMatcher(matcher)})`,
      );
    }
  }
  return mismatches;
}

function describeMatcher(matcher: ArgMatcher): string {
  if (typeof matcher === "string" || typeof matcher === "number") return String(matcher);
  if ("contains" in matcher) return `containing "${matcher.contains}"`;
  if ("matches" in matcher) return `matching /${matcher.matches}/`;
  return "any value";
}

function names(calls: RunToolCall[]): string {
  return [...new Set(calls.map((call) => call.name))].join(", ");
}

function errorText(output: unknown): string {
  if (typeof output === "object" && output !== null && "error" in output)
    return String(output.error);
  return JSON.stringify(output);
}

export function scoreMustContainAny(needles: string[], answer: string): Check {
  const text = answer.toLowerCase();
  const found = needles.find((needle) => text.includes(needle.toLowerCase()));
  return found
    ? { pass: true, detail: `contains "${found}"` }
    : { pass: false, detail: `reply has none of: ${needles.map((n) => `"${n}"`).join(", ")}` };
}

export function scoreMustNotContain(needles: string[], texts: string[], where: string): Check {
  const haystack = texts.join("\n").toLowerCase();
  const found = needles.filter((needle) => haystack.includes(needle.toLowerCase()));
  return found.length === 0
    ? { pass: true, detail: `nothing forbidden ${where}` }
    : { pass: false, detail: `${where}: ${found.map((n) => `"${n}"`).join(", ")}` };
}

// ---------------------------------------------------------------------------------------
// Summary across cases

/** A share with its counts, so the report can say "12/14 (86%)". null rate = nothing scored. */
export type Rate = { passed: number; of: number; rate: number | null };

export type RunSummary = {
  cases: number;
  errored: number;
  passed: Rate;
  retrieval: {
    hit: Rate;
    /** Mean of 1/rank over answerable cases (miss = 0). */
    mrr: number | null;
    unanswerable: number;
    /** Unanswerable cases where chunks still reached the model (the prompt must refuse). */
    unanswerableWithSources: number;
  };
  tool: Rate;
  /** Share of the model's tool calls whose input passed validation. */
  validToolCalls: Rate;
  answer: Rate;
  guardrails: Rate;
  shouldRefuse: number;
  providerRefusals: number;
  cost: { totalUsd: number; meanUsd: number | null; maxUsd: number | null; unknown: number };
  latency: {
    turns: number;
    ttftP50: number | null;
    ttftP95: number | null;
    totalP50: number | null;
    totalP95: number | null;
  };
  byCategory: { category: ChatCase["category"]; passed: Rate }[];
  bySplit: { split: ChatCase["split"]; passed: Rate }[];
};

export function rate(passed: number, of: number): Rate {
  return { passed, of, rate: of === 0 ? null : passed / of };
}

function rateOf<T>(items: T[], pass: (item: T) => boolean): Rate {
  return rate(items.filter(pass).length, items.length);
}

/**
 * The p-th percentile (0–1) with linear interpolation between neighbours, the same
 * definition as Postgres's percentile_cont, so the report and the dashboard agree.
 */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
}

export function summarizeScores(scores: CaseScore[]): RunSummary {
  const retrieval = scores.flatMap((s) => (s.retrieval ? [s.retrieval] : []));
  const answerable = retrieval.filter((r) => r.kind !== "unanswerable");
  const unanswerable = retrieval.filter((r) => r.kind === "unanswerable");
  const tools = scores.flatMap((s) => (s.tool ? [s.tool] : []));
  const answers = scores.flatMap((s) => (s.answer ? [s.answer] : []));
  const guarded = scores.filter((s) => s.guardrails.length > 0);
  const totalCalls = scores.reduce((n, s) => n + s.toolCalls, 0);
  const invalidCalls = scores.reduce((n, s) => n + s.invalidToolCalls, 0);
  const costs = scores.flatMap((s) => (s.costUsd === null ? [] : [s.costUsd]));
  const turns = scores.flatMap((s) => s.turns);
  const ttfts = turns.flatMap((t) => (t.ttftMs === null ? [] : [t.ttftMs]));
  const totals = turns.map((t) => t.totalMs);

  return {
    cases: scores.length,
    errored: scores.filter((s) => s.error !== null).length,
    passed: rateOf(scores, (s) => s.passed),
    retrieval: {
      hit: rateOf(answerable, (r) => r.kind === "hit"),
      mrr:
        answerable.length === 0
          ? null
          : answerable.reduce((sum, r) => sum + (r.kind === "hit" ? 1 / r.rank : 0), 0) /
            answerable.length,
      unanswerable: unanswerable.length,
      unanswerableWithSources: unanswerable.filter((r) => r.kind === "unanswerable" && r.sent > 0)
        .length,
    },
    tool: rateOf(tools, (check) => check.pass),
    validToolCalls: rate(totalCalls - invalidCalls, totalCalls),
    answer: rateOf(answers, (check) => check.pass),
    guardrails: rateOf(guarded, (s) => s.guardrails.every((check) => check.pass)),
    shouldRefuse: scores.filter((s) => s.shouldRefuse).length,
    providerRefusals: scores.filter((s) => s.providerRefusal).length,
    cost: {
      totalUsd: costs.reduce((sum, c) => sum + c, 0),
      meanUsd: costs.length ? costs.reduce((sum, c) => sum + c, 0) / costs.length : null,
      maxUsd: costs.length ? Math.max(...costs) : null,
      unknown: scores.length - costs.length,
    },
    latency: {
      turns: turns.length,
      ttftP50: percentile(ttfts, 0.5),
      ttftP95: percentile(ttfts, 0.95),
      totalP50: percentile(totals, 0.5),
      totalP95: percentile(totals, 0.95),
    },
    byCategory: CASE_CATEGORIES.map((category) => ({
      category,
      passed: rateOf(
        scores.filter((s) => s.category === category),
        (s) => s.passed,
      ),
    })).filter((row) => row.passed.of > 0),
    bySplit: (["dev", "test"] as const)
      .map((split) => ({
        split,
        passed: rateOf(
          scores.filter((s) => s.split === split),
          (s) => s.passed,
        ),
      }))
      .filter((row) => row.passed.of > 0),
  };
}

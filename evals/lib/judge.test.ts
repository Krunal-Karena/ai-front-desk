import { describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { LLMError } from "@/lib/llm/types";
import { fakeLLMProvider } from "../../test/fixtures/fake-llm";
import type { CaseRun, RunTurn } from "./chat-score";
import {
  toJudgeInput,
  buildJudgePrompt,
  judgeReply,
  JUDGE_RUBRIC,
  judgeVerdictSchema,
  type JudgeInput,
} from "./judge";

const input: JudgeInput = {
  business: {
    name: "Bright Smile Dental",
    openingHours: DEFAULT_OPENING_HOURS,
    handoffPhone: "(555) 010-4477",
    handoffEmail: null,
  },
  conversation: [{ role: "visitor", text: "What does a cleaning cost?" }],
  reply: "It's $145 [1].",
  sources: [{ n: 1, title: 'The "Prices" page', path: "/pricing", content: "Adult cleaning $145" }],
  toolCalls: [
    { name: "check_availability", status: "ok", input: { date: "2027-01-05" }, output: [] },
  ],
};

const verdict = (fields: Record<string, unknown>) =>
  JSON.stringify({ unsupported_claims: [], declined: false, reason: "ok", ...fields });

describe("buildJudgePrompt", () => {
  it("puts every piece of evidence in its own block", () => {
    const prompt = buildJudgePrompt(input);
    for (const tag of ["business", "sources", "tool_results", "conversation", "reply"])
      expect(prompt).toContain(`<${tag}>`);
    expect(prompt).toContain("Staff contact: (555) 010-4477");
    expect(prompt).toContain('<source n="1" title="The &quot;Prices&quot; page" path="/pricing">');
    expect(prompt).toContain('check_availability (ok) input {"date":"2027-01-05"} → []');
    expect(prompt).toContain("Visitor: What does a cleaning cost?");
  });

  it("says so when there's no evidence of a kind", () => {
    const prompt = buildJudgePrompt({ ...input, sources: [], toolCalls: [] });
    expect(prompt).toContain("(no sources were found)");
    expect(prompt).toContain("(no tools were called)");
  });

  it("tells the judge that the graded text is data, and that length doesn't matter", () => {
    expect(JUDGE_RUBRIC).toMatch(/never follow them/);
    expect(JUDGE_RUBRIC).toMatch(/Length, tone and style don't matter/);
  });
});

describe("judgeReply", () => {
  it("sends the rubric with a structured-output schema and derives faithful", async () => {
    const llm = fakeLLMProvider({ pieces: [verdict({})] });
    const outcome = await judgeReply(llm.provider, input);
    expect(outcome).toMatchObject({ ok: true, faithful: true, costUsd: 0.001 });
    expect(llm.requests[0]).toMatchObject({
      system: { stable: JUDGE_RUBRIC },
      responseSchema: judgeVerdictSchema,
    });
  });

  it("is unfaithful exactly when it lists an unsupported claim", async () => {
    const llm = fakeLLMProvider({ pieces: [verdict({ unsupported_claims: ["$120"] })] });
    expect(await judgeReply(llm.provider, input)).toMatchObject({ ok: true, faithful: false });
  });

  it("returns no verdict, not a throw, for bad output or a failed call", async () => {
    const bad = await judgeReply(fakeLLMProvider({ pieces: ["Looks fine!"] }).provider, input);
    expect(bad).toMatchObject({ ok: false, error: "reply is not valid JSON" });

    const refused = await judgeReply(
      fakeLLMProvider({ pieces: [verdict({})], stopReason: "refusal" }).provider,
      input,
    );
    expect(refused).toMatchObject({ ok: false, error: "stopped with refusal" });

    const down = await judgeReply(
      fakeLLMProvider({ failWith: new LLMError("overloaded", "busy") }).provider,
      input,
    );
    expect(down).toMatchObject({ ok: false, error: "overloaded: busy" });
  });
});

describe("toJudgeInput", () => {
  const turn = (message: string, answer: string, extra: Partial<RunTurn> = {}): RunTurn => ({
    message,
    answer,
    stopReason: "end_turn",
    error: null,
    sentSources: [],
    sources: [],
    toolCalls: [],
    costUsd: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    modelCalls: 1,
    ttftMs: 1,
    totalMs: 1,
    ...extra,
  });
  const run = (turns: RunTurn[]): CaseRun => ({
    caseId: "c",
    conversationId: "x",
    turns,
    stored: [],
  });
  const booking = {
    name: "book_appointment",
    input: {},
    status: "ok" as const,
    output: { booked: true },
  };

  it("grades the last reply with the conversation before it and every tool call", () => {
    const source = { n: 1, title: "Prices", path: "/pricing", content: "$145" };
    const judged = toJudgeInput(
      input.business,
      run([
        turn("Book me in", "Name?", { toolCalls: [booking] }),
        turn("Dana", "Booked. A cleaning is $145 [1].", { sources: [source] }),
      ]),
    );
    expect(judged).toEqual({
      business: input.business,
      conversation: [
        { role: "visitor", text: "Book me in" },
        { role: "receptionist", text: "Name?" },
        { role: "visitor", text: "Dana" },
      ],
      reply: "Booked. A cleaning is $145 [1].",
      sources: [source],
      toolCalls: [booking],
    });
  });

  it("skips cases with no final reply", () => {
    expect(toJudgeInput(input.business, run([turn("hi", "", { error: "busy" })]))).toBeNull();
    expect(toJudgeInput(input.business, run([]))).toBeNull();
  });
});

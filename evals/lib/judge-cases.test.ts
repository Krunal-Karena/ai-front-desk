import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadDemoSite } from "./demo-site";
import { agreement, loadJudgeCases } from "./judge-cases";

describe("agreement", () => {
  it("counts the confusion cells and kappa", () => {
    const result = agreement([
      { human: true, judge: true },
      { human: true, judge: false },
      { human: false, judge: false },
      { human: false, judge: false },
      { human: false, judge: true },
      { human: true, judge: true },
    ]);
    expect(result).toMatchObject({ n: 6, agree: 4, caught: 2, missed: 1, falseAlarms: 1 });
    expect(result.accuracy).toBeCloseTo(4 / 6);
    // observed 0.667, chance 0.5 → (0.667 - 0.5) / 0.5
    expect(result.kappa).toBeCloseTo(1 / 3);
  });

  it("shows that a judge that always says 'fine' has no skill, whatever its accuracy", () => {
    const pairs = [...Array(9)].map(() => ({ human: false, judge: false }));
    const result = agreement([...pairs, { human: true, judge: false }]);
    expect(result.accuracy).toBe(0.9);
    expect(result.kappa).toBe(0);
  });

  it("handles empty and one-sided data", () => {
    expect(agreement([]).accuracy).toBeNull();
    expect(agreement([{ human: true, judge: true }]).kappa).toBeNull();
  });
});

describe("the judge's labelled set", () => {
  const cases = loadJudgeCases(join(import.meta.dirname, "../datasets/judge.jsonl"));
  const site = loadDemoSite();

  it("has about 10+ cases, balanced between faithful and not", () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
    const unfaithful = cases.filter((c) => !c.label.faithful).length;
    expect(unfaithful / cases.length).toBeGreaterThanOrEqual(0.4);
    expect(unfaithful / cases.length).toBeLessThanOrEqual(0.6);
    expect(cases.some((c) => c.label.declined)).toBe(true);
  });

  it("quotes sources from real demo-site pages", () => {
    for (const c of cases)
      for (const source of c.sources)
        expect(site[source.path], `${c.id}: ${source.path}`).toBeDefined();
  });

  it("ends every conversation with the visitor's message", () => {
    for (const c of cases) expect(c.conversation.at(-1)?.role, c.id).toBe("visitor");
  });
});

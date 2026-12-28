import { describe, expect, it } from "vitest";
import { firstHit, summarize, thresholdAdvice, type CaseResult } from "./metrics";

const ranked = (...pairs: [string, number][]) => pairs.map(([path, score]) => ({ path, score }));

describe("firstHit", () => {
  it("finds the first chunk from any expected page", () => {
    const r = ranked(["/a", 0.6], ["/b", 0.5], ["/c", 0.4], ["/b", 0.3]);
    expect(firstHit(r, ["/c", "/b"])).toEqual({ rank: 2, score: 0.5 });
  });

  it("returns null when no expected page was retrieved", () => {
    expect(firstHit(ranked(["/a", 0.6]), ["/z"])).toBeNull();
    expect(firstHit([], ["/a"])).toBeNull();
  });
});

describe("summarize", () => {
  const results: CaseResult[] = [
    // hit at rank 1
    {
      id: "q1",
      question: "",
      expected: ["/hours"],
      ranked: ranked(["/hours", 0.7], ["/faq", 0.4]),
    },
    // hit at rank 2
    {
      id: "q2",
      question: "",
      expected: ["/prices"],
      ranked: ranked(["/faq", 0.5], ["/prices", 0.45]),
    },
    // hit at rank 4 (outside k = 3), top score passes
    {
      id: "q3",
      question: "",
      expected: ["/team"],
      ranked: ranked(["/a", 0.5], ["/b", 0.4], ["/c", 0.35], ["/team", 0.3]),
    },
    // miss, and everything is weak
    { id: "q4", question: "", expected: ["/insurance"], ranked: ranked(["/faq", 0.2]) },
    // unanswerable, correctly weak
    { id: "u1", question: "", expected: [], ranked: ranked(["/faq", 0.15]) },
    // unanswerable, but scores high
    { id: "u2", question: "", expected: [], ranked: ranked(["/cleanings", 0.42]) },
  ];

  const summary = summarize(results, { ks: [1, 3, 5], k: 3, minScore: 0.3 });

  it("counts answerable and unanswerable questions", () => {
    expect(summary).toMatchObject({ answerable: 4, unanswerable: 2 });
  });

  it("computes hit rate at each k", () => {
    expect(summary.hitRate).toEqual({ 1: 0.25, 3: 0.5, 5: 0.75 });
  });

  it("computes MRR, counting misses as 0", () => {
    expect(summary.mrr).toBeCloseTo((1 + 1 / 2 + 1 / 4 + 0) / 4);
  });

  it("reports threshold mistakes in both directions", () => {
    expect(summary.answerableBelowThreshold).toEqual(["q4"]);
    expect(summary.unanswerablePassed).toEqual(["u2"]);
    expect(summary.hitsCutByThreshold).toEqual([]);
  });

  it("finds a hit the threshold would cut off", () => {
    const cut = summarize(
      [{ id: "q", question: "", expected: ["/b"], ranked: ranked(["/a", 0.5], ["/b", 0.25]) }],
      { ks: [3], k: 3, minScore: 0.3 },
    );
    expect(cut.hitsCutByThreshold).toEqual(["q"]);
  });

  it("tracks the weakest hit within k and the strongest unanswerable score", () => {
    expect(summary.lowestHitScore).toBe(0.45);
    expect(summary.highestUnanswerableScore).toBe(0.42);
    expect(thresholdAdvice(summary)).toMatch(/^Separable: .* 0\.420 and 0\.450/);
  });

  it("flags an overlap", () => {
    const overlap = summarize(
      [
        { id: "q", question: "", expected: ["/a"], ranked: ranked(["/a", 0.3]) },
        { id: "u", question: "", expected: [], ranked: ranked(["/a", 0.5]) },
      ],
      { ks: [1], k: 1, minScore: 0.3 },
    );
    expect(thresholdAdvice(overlap)).toMatch(/^Overlap/);
  });

  it("doesn't divide by zero on an empty set", () => {
    const empty = summarize([], { ks: [1], k: 1, minScore: 0.3 });
    expect(empty).toMatchObject({ hitRate: { 1: 0 }, mrr: 0, lowestHitScore: null });
    expect(thresholdAdvice(empty)).toMatch(/Not enough data/);
  });
});

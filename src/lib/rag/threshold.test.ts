import { describe, expect, it } from "vitest";
import { applyMinScore, distanceToScore } from "./threshold";

describe("distanceToScore", () => {
  it("maps cosine distance to similarity", () => {
    expect(distanceToScore(0)).toBe(1); // same direction
    expect(distanceToScore(1)).toBe(0); // unrelated (orthogonal)
    expect(distanceToScore(2)).toBe(-1); // opposite
    expect(distanceToScore(0.25)).toBeCloseTo(0.75);
  });
});

describe("applyMinScore", () => {
  const results = [{ score: 0.8 }, { score: 0.3 }, { score: 0.29 }, { score: 0.1 }];

  it("keeps results at or above the threshold and keeps their order", () => {
    const { kept, dropped } = applyMinScore(results, 0.3);
    expect(kept).toEqual([{ score: 0.8 }, { score: 0.3 }]);
    expect(dropped).toEqual([{ score: 0.29 }, { score: 0.1 }]);
  });

  it("returns nothing kept when no result is good enough", () => {
    expect(applyMinScore(results, 0.9).kept).toEqual([]);
  });

  it("keeps everything with a threshold of 0 or below", () => {
    expect(applyMinScore(results, 0).kept).toHaveLength(4);
  });
});

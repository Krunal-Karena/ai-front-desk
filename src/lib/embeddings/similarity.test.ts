import { describe, expect, it } from "vitest";
import { embeddingCostUsd } from "./models";
import { cosineSimilarity } from "./similarity";

describe("cosineSimilarity", () => {
  it("is 1 for vectors pointing the same way, whatever their length", () => {
    expect(cosineSimilarity([1, 2, 3], [2, 4, 6])).toBeCloseTo(1);
  });

  it("is 0 for perpendicular (unrelated) vectors", () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
  });

  it("is -1 for opposite vectors", () => {
    expect(cosineSimilarity([1, 1], [-1, -1])).toBeCloseTo(-1);
  });

  it("matches the dot product for unit-length vectors", () => {
    const a = [0.6, 0.8];
    const b = [0.8, 0.6];
    expect(cosineSimilarity(a, b)).toBeCloseTo(0.6 * 0.8 + 0.8 * 0.6);
  });

  it("returns 0 for a zero vector instead of dividing by zero", () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
  });

  it("refuses vectors of different lengths (e.g. from two models)", () => {
    expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow(/lengths differ/);
  });
});

describe("embeddingCostUsd", () => {
  it("prices tokens per million", () => {
    expect(embeddingCostUsd("text-embedding-3-small", 1_000_000)).toBeCloseTo(0.02);
    expect(embeddingCostUsd("text-embedding-3-small", 50_000)).toBeCloseTo(0.001);
  });

  it("throws for a model with no configured price, so costs are never silently 0", () => {
    expect(() => embeddingCostUsd("mystery-model", 10)).toThrow(/No price configured/);
  });
});

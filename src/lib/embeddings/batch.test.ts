import { describe, expect, it } from "vitest";
import { batchTexts } from "./batch";

/** 1 token per character keeps the arithmetic obvious. */
const byChars = (text: string) => text.length;

describe("batchTexts", () => {
  it("returns no batches for no texts", () => {
    expect(batchTexts([], byChars, { maxInputs: 10, maxTokens: 100 })).toEqual([]);
  });

  it("keeps everything in one batch when it fits", () => {
    expect(batchTexts(["a", "bb", "ccc"], byChars, { maxInputs: 10, maxTokens: 100 })).toEqual([
      ["a", "bb", "ccc"],
    ]);
  });

  it("starts a new batch at the input-count limit", () => {
    expect(
      batchTexts(["a", "b", "c", "d", "e"], byChars, { maxInputs: 2, maxTokens: 100 }),
    ).toEqual([["a", "b"], ["c", "d"], ["e"]]);
  });

  it("starts a new batch before the token limit would be exceeded", () => {
    const texts = ["aaaa", "bbbb", "cccc"]; // 4 tokens each
    expect(batchTexts(texts, byChars, { maxInputs: 10, maxTokens: 9 })).toEqual([
      ["aaaa", "bbbb"],
      ["cccc"],
    ]);
  });

  it("gives an oversized text its own batch instead of dropping it", () => {
    const texts = ["a", "x".repeat(50), "b"];
    expect(batchTexts(texts, byChars, { maxInputs: 10, maxTokens: 10 })).toEqual([
      ["a"],
      ["x".repeat(50)],
      ["b"],
    ]);
  });

  it("keeps the original order across batches", () => {
    const texts = Array.from({ length: 25 }, (_, i) => `t${i}`);
    const batches = batchTexts(texts, byChars, { maxInputs: 7, maxTokens: 1000 });
    expect(batches.flat()).toEqual(texts);
  });
});

import { describe, expect, it } from "vitest";
import { LLM_PRICES, llmCostUsd, sumCosts } from "./pricing";

const none = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

describe("llmCostUsd", () => {
  it("prices each kind of token at its own rate", () => {
    // Opus 5.5: $4 in, $20 out, $0.20 cache read, $5 cache write per 1M tokens.
    expect(llmCostUsd("claude-opus-5-5", { ...none, inputTokens: 1_000_000 })).toBeCloseTo(4);
    expect(llmCostUsd("claude-opus-5-5", { ...none, outputTokens: 1_000_000 })).toBeCloseTo(20);
    expect(llmCostUsd("claude-opus-5-5", { ...none, cacheReadTokens: 1_000_000 })).toBeCloseTo(0.2);
    expect(llmCostUsd("claude-opus-5-5", { ...none, cacheWriteTokens: 1_000_000 })).toBeCloseTo(5);
  });

  it("adds the four parts together", () => {
    const cost = llmCostUsd("claude-opus-5-5", {
      inputTokens: 2_000,
      outputTokens: 500,
      cacheReadTokens: 10_000,
      cacheWriteTokens: 0,
    });
    // 2000×4 + 500×20 + 10000×0.2 = 8000 + 10000 + 2000 = 20000 per million → $0.02
    expect(cost).toBeCloseTo(0.02, 10);
  });

  it("returns null for a model without a price", () => {
    expect(llmCostUsd("some-future-model", { ...none, inputTokens: 10 })).toBeNull();
  });

  it("prices cache writes at 1.25× input (5-minute cache) for every listed model", () => {
    for (const price of Object.values(LLM_PRICES)) {
      expect(price.cacheWrite).toBeCloseTo(price.input * 1.25);
    }
  });
});

describe("sumCosts", () => {
  it("adds known costs", () => {
    expect(sumCosts([0.01, 0.02])).toBeCloseTo(0.03);
    expect(sumCosts([])).toBe(0);
  });

  it("is unknown if any part is unknown", () => {
    expect(sumCosts([0.01, null])).toBeNull();
  });
});

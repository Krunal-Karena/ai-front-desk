import { describe, expect, it } from "vitest";
import { formatCount, formatMs, formatPercent, formatUsd } from "./format";
import { cacheHitRate, fillDays, lastDays, localDay, niceMax, summarizeCalls } from "./summary";

describe("localDay", () => {
  it("uses the business's calendar, not UTC", () => {
    const now = new Date("2027-01-01T03:00:00Z"); // still Dec 31 in Chicago
    expect(localDay(now, "America/Chicago")).toBe("2026-12-31");
    expect(localDay(now, "UTC")).toBe("2027-01-01");
  });
});

describe("lastDays", () => {
  it("lists days oldest first, across month and year ends", () => {
    expect(lastDays("2027-01-02", 4)).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
    ]);
  });

  it("doesn't skip or repeat a day over a DST change", () => {
    const days = lastDays("2027-03-16", 7); // US clocks change on 2027-03-14
    expect(new Set(days).size).toBe(7);
    expect(days[0]).toBe("2027-03-10");
  });
});

describe("fillDays", () => {
  it("puts 0 on days without rows, in the given order", () => {
    const rows = [
      { day: "2027-01-02", cost: 0.5 },
      { day: "2026-12-31", cost: 0.25 },
    ];
    expect(fillDays(lastDays("2027-01-02", 3), rows, (r) => r.cost)).toEqual([
      { day: "2026-12-31", value: 0.25 },
      { day: "2027-01-01", value: 0 },
      { day: "2027-01-02", value: 0.5 },
    ]);
  });
});

describe("cacheHitRate", () => {
  it("is cache reads over the whole prompt", () => {
    expect(cacheHitRate({ inputTokens: 200, cacheReadTokens: 700, cacheWriteTokens: 100 })).toBe(
      0.7,
    );
  });

  it("is null with no prompts", () => {
    expect(cacheHitRate({ inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })).toBeNull();
  });
});

describe("format", () => {
  it.each([
    [null, "cost unknown"],
    [0, "$0"],
    [0.0000002, "<$0.00001"],
    [0.000123, "$0.00012"],
    [0.0421, "$0.042"],
    [12.5, "$12.50"],
  ])("formatUsd(%j) → %s", (usd, expected) => {
    expect(formatUsd(usd)).toBe(expected);
  });

  it("formats times, counts and percentages", () => {
    expect(formatMs(850)).toBe("850 ms");
    expect(formatMs(2340)).toBe("2.3 s");
    expect(formatCount(12_345)).toBe("12,345");
    expect(formatCount(1_250_000)).toBe("1.25M");
    expect(formatPercent(0.734)).toBe("73%");
    expect(formatPercent(null)).toBe("n/a");
  });
});

describe("summarizeCalls", () => {
  const call = (kind: string, costUsd: number | null) => ({
    kind,
    inputTokens: 100,
    outputTokens: 20,
    cacheReadTokens: 900,
    cacheWriteTokens: 0,
    costUsd,
  });

  it("adds up tokens and cost, and counts calls by kind", () => {
    expect(
      summarizeCalls([call("embedding", 0.00001), call("chat", 0.002), call("chat", 0.003)]),
    ).toEqual({
      chatCalls: 2,
      embeddingCalls: 1,
      inputTokens: 300,
      outputTokens: 60,
      cacheReadTokens: 2700,
      cacheWriteTokens: 0,
      costUsd: expect.closeTo(0.00501, 10),
    });
  });

  it("makes the cost unknown if any call's cost is unknown", () => {
    expect(summarizeCalls([call("chat", 0.002), call("chat", null)]).costUsd).toBeNull();
  });
});

describe("niceMax", () => {
  it.each([
    [0.042, 0.05],
    [0.05, 0.05],
    [7, 10],
    [130, 200],
    [1, 1],
    [0.0000123, 0.00002],
    [0, 1],
  ])("%s → %s", (value, expected) => {
    expect(niceMax(value)).toBe(expected);
  });
});

/**
 * Pure helpers for the metrics page: calendar days in the business's timezone, filling
 * gaps in per-day series, and the cache hit rate.
 */

/** The calendar date ("2027-01-01") at `now` in `timezone`. */
export function localDay(now: Date, timezone: string): string {
  // en-CA formats dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * The last `count` calendar days ending with `today`, oldest first. Date-only math in UTC,
 * where every day is 24 hours (no DST), so it can't skip or repeat a day.
 */
export function lastDays(today: string, count: number): string[] {
  const end = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: count }, (_, i) =>
    new Date(end - (count - 1 - i) * 86_400_000).toISOString().slice(0, 10),
  );
}

/**
 * One value per day, in `days` order, with 0 for days that had no rows. SQL's GROUP BY only
 * returns days that had data; a chart must still show the quiet days, or gaps vanish.
 */
export function fillDays<T extends { day: string }>(
  days: readonly string[],
  rows: readonly T[],
  pick: (row: T) => number,
): { day: string; value: number }[] {
  const byDay = new Map(rows.map((row) => [row.day, pick(row)]));
  return days.map((day) => ({ day, value: byDay.get(day) ?? 0 }));
}

/**
 * Share of prompt tokens served from the prompt cache. Input, cache-write and cache-read
 * tokens are disjoint parts of the prompt, so together they are the whole prompt. Null
 * when there were no prompts.
 */
export function cacheHitRate(tokens: {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}): number | null {
  const prompt = tokens.inputTokens + tokens.cacheReadTokens + tokens.cacheWriteTokens;
  return prompt === 0 ? null : tokens.cacheReadTokens / prompt;
}

type CallUsage = {
  kind: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
};

/**
 * A conversation's logged calls added up. Cost is null if any call has no known price:
 * a total that silently left a call out would look precise and be wrong.
 */
export function summarizeCalls(calls: readonly CallUsage[]) {
  const sum = (pick: (call: CallUsage) => number) => calls.reduce((n, c) => n + pick(c), 0);
  return {
    chatCalls: calls.filter((call) => call.kind === "chat").length,
    embeddingCalls: calls.filter((call) => call.kind === "embedding").length,
    inputTokens: sum((c) => c.inputTokens),
    outputTokens: sum((c) => c.outputTokens),
    cacheReadTokens: sum((c) => c.cacheReadTokens),
    cacheWriteTokens: sum((c) => c.cacheWriteTokens),
    costUsd: calls.some((call) => call.costUsd === null) ? null : sum((c) => c.costUsd ?? 0),
  };
}

/**
 * A round axis maximum at or above `value`: 1, 2 or 5 times a power of ten (0.042 → 0.05,
 * 7 → 10, 130 → 200), so gridlines land on readable numbers. 1 for an empty chart.
 */
export function niceMax(value: number): number {
  if (!(value > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 5, 10].find((m) => m * power >= value * (1 - 1e-9))!;
  return Number((step * power).toPrecision(12));
}

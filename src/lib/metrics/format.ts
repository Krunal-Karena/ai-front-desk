/**
 * Number formatting for the owner's views (playground debug panel, conversations,
 * metrics). Pure, so safe in client and server components.
 */

/** Per-turn costs are fractions of a cent, so small values get more decimals. */
export function formatUsd(usd: number | null): string {
  if (usd === null) return "cost unknown";
  if (usd === 0) return "$0";
  // A single embedding costs millionths of a dollar: not free, just too small to print.
  if (usd < 0.00001) return "<$0.00001";
  return `$${usd < 0.01 ? usd.toFixed(5) : usd < 10 ? usd.toFixed(3) : usd.toFixed(2)}`;
}

export function formatMs(ms: number | null): string {
  if (ms === null) return "n/a";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** 1234 → "1,234"; 1_250_000 → "1.25M". */
export function formatCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  return n.toLocaleString("en-US");
}

export function formatPercent(ratio: number | null): string {
  return ratio === null ? "n/a" : `${Math.round(ratio * 100)}%`;
}

/** "Mon, Jan 4, 10:00 AM" at the business (owners read times in their own timezone). */
export function formatWhen(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

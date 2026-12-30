import { WEEKDAYS, type Weekday } from "../business/settings";

/**
 * Wall-clock time in a business's timezone ↔ absolute instants (Date, stored as timestamptz).
 *
 * Opening hours are wall-clock ("09:00 in America/Chicago"); the database stores instants.
 * The offset between them changes with daylight saving time, so it's looked up per date
 * with the built-in Intl API instead of being a fixed number. No library needed.
 *
 * Local dates are "YYYY-MM-DD" strings and times "HH:MM": plain values, no hidden timezone.
 */

export const DATE_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export type LocalDateTime = { date: string; time: string; weekday: Weekday };

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let f = formatters.get(timezone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timezone, f);
  }
  return f;
}

function wallClockParts(instant: Date, timezone: string) {
  const parts = Object.fromEntries(
    formatter(timezone)
      .formatToParts(instant)
      .map((part) => [part.type, part.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

/** How far the zone's wall clock is ahead of UTC at this instant, in minutes (Chicago: -360 or -300). */
export function offsetMinutes(instant: Date, timezone: string): number {
  const p = wallClockParts(instant, timezone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60_000);
}

/** The instant shown as `date time` on the business's wall clock. */
export function zonedToInstant(date: string, time: string, timezone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const [h, min] = time.split(":").map(Number) as [number, number];
  const naive = Date.UTC(y, m - 1, d, h, min);
  // Guess with the offset at the naive instant, then correct once: the offset at the
  // result can differ when the date is next to a DST change.
  const first = naive - offsetMinutes(new Date(naive), timezone) * 60_000;
  return new Date(naive - offsetMinutes(new Date(first), timezone) * 60_000);
}

/**
 * True if `date time` exists on that wall clock. On a spring-forward day 02:30 never
 * happens; it would silently come back as 03:30.
 */
export function wallClockExists(date: string, time: string, timezone: string): boolean {
  const local = instantToZoned(zonedToInstant(date, time, timezone), timezone);
  return local.date === date && local.time === time;
}

export function instantToZoned(instant: Date, timezone: string): LocalDateTime {
  const p = wallClockParts(instant, timezone);
  const date = `${p.year}-${pad(p.month)}-${pad(p.day)}`;
  return { date, time: `${pad(p.hour)}:${pad(p.minute)}`, weekday: weekdayOf(date) };
}

export function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  // getUTCDay: 0 = Sunday. WEEKDAYS starts on Monday.
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7]!;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (both local dates). */
export function daysBetween(from: string, to: string): number {
  const ms = (date: string) => Date.parse(`${date}T00:00:00Z`);
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

/** "2027-02-30" matches the pattern but isn't a date. */
export function isRealDate(date: string): boolean {
  return DATE_PATTERN.test(date) && addDays(date, 0) === date;
}

export function minutesOf(time: string): number {
  const [h, m] = time.split(":").map(Number) as [number, number];
  return h * 60 + m;
}

export function timeOf(minutes: number): string {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

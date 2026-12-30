import type { OpeningHours } from "../business/settings";
import { CALENDAR } from "./config";
import {
  addDays,
  daysBetween,
  instantToZoned,
  isRealDate,
  minutesOf,
  timeOf,
  wallClockExists,
  weekdayOf,
  zonedToInstant,
} from "./time";

/**
 * Appointment slots, as pure functions: given a business's hours, its existing bookings
 * and the current time, which start times are free? No database here, so every rule is
 * unit-tested; the booking code calls the same function to re-check a requested slot.
 */

export type CalendarRules = {
  timezone: string;
  openingHours: OpeningHours;
  appointmentMinutes: number;
};

/** An existing booking (or anything else that blocks time). */
export type BusyRange = { startsAt: Date; endsAt: Date };

export type Slot = {
  /** Local date and start time at the business. */
  date: string;
  time: string;
  startsAt: Date;
  endsAt: Date;
};

/**
 * The free slots on one local date. Each opening interval is cut into back-to-back
 * appointments starting at its opening time; a slot must end by closing time, start at
 * least CALENDAR.minNoticeMinutes from now, and not overlap a busy range.
 */
export function freeSlots(
  rules: CalendarRules,
  date: string,
  busy: readonly BusyRange[],
  now: Date,
): Slot[] {
  const length = rules.appointmentMinutes;
  const earliest = now.getTime() + CALENDAR.minNoticeMinutes * 60_000;
  const slots: Slot[] = [];

  for (const interval of rules.openingHours[weekdayOf(date)]) {
    const close = minutesOf(interval.close);
    for (let start = minutesOf(interval.open); start + length <= close; start += length) {
      const time = timeOf(start);
      // A time skipped by a spring-forward DST change can't be booked.
      if (!wallClockExists(date, time, rules.timezone)) continue;
      const startsAt = zonedToInstant(date, time, rules.timezone);
      // Duration is real elapsed time, so an appointment across a DST change still lasts `length`.
      const endsAt = new Date(startsAt.getTime() + length * 60_000);
      if (startsAt.getTime() < earliest) continue;
      if (busy.some((b) => b.startsAt < endsAt && startsAt < b.endsAt)) continue;
      slots.push({ date, time, startsAt, endsAt });
    }
  }
  return slots;
}

/** The business's local date today. */
export function localToday(now: Date, timezone: string): string {
  return instantToZoned(now, timezone).date;
}

/**
 * Checks a requested date against the booking window (today .. today + horizon). Returns
 * a message the model can relay, or null when the date is fine.
 */
export function dateProblem(date: string, now: Date, timezone: string): string | null {
  if (!isRealDate(date)) return `"${date}" is not a valid date. Use YYYY-MM-DD.`;
  const today = localToday(now, timezone);
  const ahead = daysBetween(today, date);
  if (ahead < 0) return `${date} is in the past. Today is ${today}.`;
  if (ahead > CALENDAR.horizonDays) {
    return `Bookings open at most ${CALENDAR.horizonDays} days ahead (until ${addDays(today, CALENDAR.horizonDays)}).`;
  }
  return null;
}

/** The instant range covering local dates `from` .. `from + days - 1`, padded by a day. */
export function rangeForDates(from: string, days: number, timezone: string): BusyRange {
  // A day of padding on each side covers any timezone offset; extra rows are harmless.
  return {
    startsAt: zonedToInstant(addDays(from, -1), "00:00", timezone),
    endsAt: zonedToInstant(addDays(from, days + 1), "00:00", timezone),
  };
}

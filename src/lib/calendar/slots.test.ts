import { describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "../business/settings";
import { CALENDAR } from "./config";
import { dateProblem, freeSlots, localToday, type CalendarRules } from "./slots";
import { zonedToInstant } from "./time";

const CHICAGO = "America/Chicago";
const rules: CalendarRules = {
  timezone: CHICAGO,
  openingHours: {
    ...DEFAULT_OPENING_HOURS,
    // Monday with a lunch break; Saturday short.
    mon: [
      { open: "09:00", close: "12:00" },
      { open: "13:00", close: "15:00" },
    ],
    sat: [{ open: "10:00", close: "11:15" }],
  },
  appointmentMinutes: 30,
};
// Wednesday 2026-12-30, 9:00 in Chicago.
const NOW = zonedToInstant("2026-12-30", "09:00", CHICAGO);

const times = (date: string, busy = [] as { startsAt: Date; endsAt: Date }[], now = NOW) =>
  freeSlots(rules, date, busy, now).map((slot) => slot.time);

describe("freeSlots", () => {
  it("cuts each opening interval into back-to-back appointments", () => {
    expect(times("2027-01-04")).toEqual([
      "09:00",
      "09:30",
      "10:00",
      "10:30",
      "11:00",
      "11:30",
      "13:00",
      "13:30",
      "14:00",
      "14:30",
    ]);
  });

  it("drops a slot that would run past closing", () => {
    // Saturday 10:00-11:15: an 11:00 start would end at 11:30, after closing.
    expect(times("2027-01-02")).toEqual(["10:00", "10:30"]);
  });

  it("offers nothing on a closed day", () => {
    expect(times("2027-01-03")).toEqual([]);
  });

  it("skips slots overlapping a booking, even one of a different length", () => {
    const busy = [
      {
        // 10:15-11:00 (booked when appointments were 45 minutes)
        startsAt: zonedToInstant("2027-01-04", "10:15", CHICAGO),
        endsAt: zonedToInstant("2027-01-04", "11:00", CHICAGO),
      },
    ];
    expect(times("2027-01-04", busy)).not.toContain("10:00");
    expect(times("2027-01-04", busy)).not.toContain("10:30");
    expect(times("2027-01-04", busy)).toContain("11:00");
    expect(times("2027-01-04", busy)).toContain("09:30");
  });

  it(`needs ${CALENDAR.minNoticeMinutes} minutes' notice`, () => {
    // Now is 09:00 today: 09:00 and 09:30 are too soon, 10:00 is fine.
    const today = freeSlots(
      {
        ...rules,
        openingHours: { ...rules.openingHours, wed: [{ open: "09:00", close: "11:00" }] },
      },
      "2026-12-30",
      [],
      NOW,
    );
    expect(today.map((slot) => slot.time)).toEqual(["10:00", "10:30"]);
  });

  it("returns absolute start and end instants", () => {
    const [first] = freeSlots(rules, "2027-01-04", [], NOW);
    expect(first!.startsAt.toISOString()).toBe("2027-01-04T15:00:00.000Z");
    expect(first!.endsAt.toISOString()).toBe("2027-01-04T15:30:00.000Z");
  });

  it("never offers a time that doesn't exist on a spring-forward night", () => {
    const night: CalendarRules = {
      ...rules,
      openingHours: { ...rules.openingHours, sun: [{ open: "01:00", close: "04:00" }] },
    };
    const sunday = freeSlots(night, "2027-03-14", [], NOW).map((slot) => slot.time);
    expect(sunday).toEqual(["01:00", "01:30", "03:00", "03:30"]);
  });
});

describe("dateProblem", () => {
  it("accepts today up to the horizon", () => {
    expect(localToday(NOW, CHICAGO)).toBe("2026-12-30");
    expect(dateProblem("2026-12-30", NOW, CHICAGO)).toBeNull();
    expect(dateProblem("2027-02-28", NOW, CHICAGO)).toBeNull();
  });

  it("explains past, too-far and invalid dates", () => {
    expect(dateProblem("2026-12-29", NOW, CHICAGO)).toMatch(/in the past. Today is 2026-12-30/);
    expect(dateProblem("2027-06-01", NOW, CHICAGO)).toMatch(/at most 60 days ahead/);
    expect(dateProblem("2027-02-30", NOW, CHICAGO)).toMatch(/not a valid date/);
  });

  it("uses the business's date, not the server's", () => {
    // 23:30 on Dec 30 in Chicago is already Dec 31 in UTC.
    const lateEvening = zonedToInstant("2026-12-30", "23:30", CHICAGO);
    expect(localToday(lateEvening, CHICAGO)).toBe("2026-12-30");
    expect(dateProblem("2026-12-30", lateEvening, CHICAGO)).toBeNull();
  });
});

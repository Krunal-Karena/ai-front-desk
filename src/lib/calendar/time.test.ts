import { describe, expect, it } from "vitest";
import {
  addDays,
  daysBetween,
  instantToZoned,
  isRealDate,
  offsetMinutes,
  wallClockExists,
  weekdayOf,
  zonedToInstant,
} from "./time";

const CHICAGO = "America/Chicago";

describe("zonedToInstant / instantToZoned", () => {
  it("uses the offset in force on that date (standard vs daylight time)", () => {
    // January: CST, UTC-6. July: CDT, UTC-5.
    expect(zonedToInstant("2027-01-04", "09:00", CHICAGO).toISOString()).toBe(
      "2027-01-04T15:00:00.000Z",
    );
    expect(zonedToInstant("2027-07-05", "09:00", CHICAGO).toISOString()).toBe(
      "2027-07-05T14:00:00.000Z",
    );
  });

  it("is correct on both sides of a DST change", () => {
    // 2027-03-14: clocks jump from 02:00 to 03:00 in Chicago.
    expect(zonedToInstant("2027-03-14", "01:30", CHICAGO).toISOString()).toBe(
      "2027-03-14T07:30:00.000Z",
    );
    expect(zonedToInstant("2027-03-14", "09:00", CHICAGO).toISOString()).toBe(
      "2027-03-14T14:00:00.000Z",
    );
    // 2026-11-01: clocks fall back from 02:00 to 01:00.
    expect(zonedToInstant("2026-11-01", "09:00", CHICAGO).toISOString()).toBe(
      "2026-11-01T15:00:00.000Z",
    );
  });

  it("round-trips, and works for other zones", () => {
    const instant = zonedToInstant("2027-01-04", "17:30", "Asia/Kolkata");
    expect(instant.toISOString()).toBe("2027-01-04T12:00:00.000Z");
    expect(instantToZoned(instant, "Asia/Kolkata")).toEqual({
      date: "2027-01-04",
      time: "17:30",
      weekday: "mon",
    });
    // The same instant is early morning in Chicago.
    expect(instantToZoned(instant, CHICAGO)).toMatchObject({ date: "2027-01-04", time: "06:00" });
  });

  it("knows the offset at an instant", () => {
    expect(offsetMinutes(new Date("2027-01-04T15:00:00Z"), CHICAGO)).toBe(-360);
    expect(offsetMinutes(new Date("2027-07-05T14:00:00Z"), CHICAGO)).toBe(-300);
  });
});

describe("wallClockExists", () => {
  it("is false for a time skipped by spring-forward", () => {
    expect(wallClockExists("2027-03-14", "02:30", CHICAGO)).toBe(false);
    expect(wallClockExists("2027-03-14", "03:30", CHICAGO)).toBe(true);
    expect(wallClockExists("2027-03-15", "02:30", CHICAGO)).toBe(true);
  });
});

describe("calendar dates", () => {
  it("adds days across months and years", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
    expect(daysBetween("2026-12-30", "2027-01-02")).toBe(3);
  });

  it("names weekdays (Monday first)", () => {
    expect(weekdayOf("2027-01-04")).toBe("mon");
    expect(weekdayOf("2027-01-03")).toBe("sun");
  });

  it("rejects dates that don't exist", () => {
    expect(isRealDate("2027-02-28")).toBe(true);
    expect(isRealDate("2027-02-30")).toBe(false);
    expect(isRealDate("next tuesday")).toBe(false);
  });
});

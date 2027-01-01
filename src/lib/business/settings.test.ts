import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPENING_HOURS,
  businessSettingsSchema,
  normalizeOrigin,
  openingHoursSchema,
  settingsFromFormData,
} from "./settings";

const valid = {
  name: "Maple Dental",
  type: "clinic",
  timezone: "America/Chicago",
  openingHours: DEFAULT_OPENING_HOURS,
  appointmentMinutes: "30",
  handoffEmail: "front@mapledental.example",
  handoffPhone: "+1 (312) 555-0100",
  allowedOrigins: ["mapledental.example"],
  widgetColor: "#1D4ED8",
  widgetGreeting: "Welcome to Maple Dental!",
  widgetPosition: "right",
};

describe("normalizeOrigin", () => {
  it.each([
    ["example.com", "https://example.com"],
    ["Example.COM", "https://example.com"],
    ["https://www.example.com/contact/?q=1", "https://www.example.com"],
    ["http://localhost:5500/test.html", "http://localhost:5500"],
    ["https://example.com:443", "https://example.com"],
    ["  https://example.com  ", "https://example.com"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeOrigin(input)).toBe(expected);
  });

  it.each([
    "",
    "not a url",
    "ftp://example.com",
    "javascript:alert(1)",
    "https://u:p@example.com",
    "intranet",
  ])("rejects %j", (input) => {
    expect(normalizeOrigin(input)).toBeNull();
  });
});

describe("openingHoursSchema", () => {
  it("accepts the default week", () => {
    expect(openingHoursSchema.parse(DEFAULT_OPENING_HOURS)).toEqual(DEFAULT_OPENING_HOURS);
  });

  it("accepts a lunch break (two intervals)", () => {
    const hours = {
      ...DEFAULT_OPENING_HOURS,
      mon: [
        { open: "09:00", close: "12:00" },
        { open: "13:00", close: "17:00" },
      ],
    };
    expect(openingHoursSchema.safeParse(hours).success).toBe(true);
  });

  it("rejects close before open", () => {
    const hours = { ...DEFAULT_OPENING_HOURS, mon: [{ open: "17:00", close: "09:00" }] };
    expect(openingHoursSchema.safeParse(hours).success).toBe(false);
  });

  it("rejects overlapping intervals", () => {
    const hours = {
      ...DEFAULT_OPENING_HOURS,
      tue: [
        { open: "09:00", close: "13:00" },
        { open: "12:00", close: "17:00" },
      ],
    };
    expect(openingHoursSchema.safeParse(hours).success).toBe(false);
  });

  it("rejects malformed times", () => {
    const hours = { ...DEFAULT_OPENING_HOURS, wed: [{ open: "9am", close: "24:00" }] };
    expect(openingHoursSchema.safeParse(hours).success).toBe(false);
  });
});

describe("businessSettingsSchema", () => {
  it("parses and normalizes valid input", () => {
    const parsed = businessSettingsSchema.parse(valid);
    expect(parsed.appointmentMinutes).toBe(30);
    expect(parsed.allowedOrigins).toEqual(["https://mapledental.example"]);
  });

  it("turns empty optional fields into null", () => {
    const parsed = businessSettingsSchema.parse({
      ...valid,
      handoffEmail: "",
      handoffPhone: " ",
      widgetGreeting: "  ",
    });
    expect(parsed.handoffEmail).toBeNull();
    expect(parsed.handoffPhone).toBeNull();
    expect(parsed.widgetGreeting).toBeNull();
  });

  it("lowercases the brand color", () => {
    expect(businessSettingsSchema.parse(valid).widgetColor).toBe("#1d4ed8");
  });

  it("dedupes origins after normalizing", () => {
    const parsed = businessSettingsSchema.parse({
      ...valid,
      allowedOrigins: ["example.com", "https://example.com/", "HTTPS://EXAMPLE.COM"],
    });
    expect(parsed.allowedOrigins).toEqual(["https://example.com"]);
  });

  it("rejects fixed UTC offsets as timezones", () => {
    expect(businessSettingsSchema.safeParse({ ...valid, timezone: "-05:00" }).success).toBe(false);
  });

  it.each([
    ["name", "A"],
    ["type", "spa"],
    ["appointmentMinutes", "5"],
    ["appointmentMinutes", "abc"],
    ["handoffEmail", "not-an-email"],
    ["handoffPhone", "call me"],
    ["widgetColor", "blue"],
    ["widgetColor", "#123"],
    ["widgetColor", "#000000;background:url(x)"],
    ["widgetGreeting", "x".repeat(301)],
    ["widgetPosition", "top"],
  ])("rejects invalid %s (%j)", (field, value) => {
    expect(businessSettingsSchema.safeParse({ ...valid, [field]: value }).success).toBe(false);
  });

  it("reports which origin is invalid", () => {
    const result = businessSettingsSchema.safeParse({
      ...valid,
      allowedOrigins: ["example.com", "nope nope"],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["allowedOrigins", 1]);
  });
});

describe("settingsFromFormData", () => {
  it("reshapes form fields into the schema's input", () => {
    const form = new FormData();
    form.set("name", "Maple Dental");
    form.set("type", "clinic");
    form.set("timezone", "America/Chicago");
    form.set("appointmentMinutes", "45");
    form.set("handoffEmail", "");
    form.set("handoffPhone", "");
    form.set("allowedOrigins", "mapledental.example\n\n  http://localhost:5500 \r\n");
    for (const day of ["mon", "tue", "wed", "thu", "fri"]) {
      form.set(`hours.${day}.open`, "08:00");
      form.set(`hours.${day}.close`, "16:00");
    }
    form.set("hours.sat.closed", "on");
    form.set("hours.sun.closed", "on");

    const parsed = businessSettingsSchema.parse(settingsFromFormData(form));
    expect(parsed.openingHours.mon).toEqual([{ open: "08:00", close: "16:00" }]);
    expect(parsed.openingHours.sat).toEqual([]);
    expect(parsed.allowedOrigins).toEqual(["https://mapledental.example", "http://localhost:5500"]);
    expect(parsed.appointmentMinutes).toBe(45);
    // Widget fields left out of the form fall back to the defaults.
    expect(parsed.widgetColor).toBe("#18181b");
    expect(parsed.widgetGreeting).toBeNull();
    expect(parsed.widgetPosition).toBe("right");
  });
});

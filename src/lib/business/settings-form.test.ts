import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPENING_HOURS,
  businessSettingsSchema,
  settingsFromFormData,
  type BusinessSettings,
} from "./settings";
import { formErrorsFromZod, formValuesFromFormData, settingsToFormValues } from "./settings-form";

const saved: BusinessSettings = {
  name: "Maple Dental",
  type: "clinic",
  timezone: "America/Chicago",
  openingHours: DEFAULT_OPENING_HOURS,
  appointmentMinutes: 30,
  handoffEmail: null,
  handoffPhone: "+1 312 555 0100",
  allowedOrigins: ["https://mapledental.example", "http://localhost:5500"],
  widgetColor: "#1d4ed8",
  widgetGreeting: "Welcome!",
  widgetPosition: "left",
};

function toFormData(values: Record<string, string>) {
  const form = new FormData();
  for (const [key, value] of Object.entries(values)) form.set(key, value);
  return form;
}

describe("settingsToFormValues", () => {
  it("round-trips through the form back to the same settings", () => {
    const form = toFormData(settingsToFormValues(saved));
    expect(businessSettingsSchema.parse(settingsFromFormData(form))).toEqual(saved);
  });

  it("marks closed days and joins origins with newlines", () => {
    const values = settingsToFormValues(saved);
    expect(values["hours.sun.closed"]).toBe("on");
    expect(values["hours.mon.closed"]).toBeUndefined();
    expect(values.allowedOrigins).toBe("https://mapledental.example\nhttp://localhost:5500");
  });
});

describe("formValuesFromFormData", () => {
  it("keeps string fields and drops Next's internal action fields", () => {
    const form = toFormData({ name: "X", $ACTION_ID_abc: "" });
    expect(formValuesFromFormData(form)).toEqual({ name: "X" });
  });
});

describe("formErrorsFromZod", () => {
  it("maps nested schema paths to form field names", () => {
    const values = settingsToFormValues(saved);
    values["hours.tue.close"] = "08:00"; // before open
    values.allowedOrigins = "mapledental.example\nnot a site";
    values.name = "";
    const result = businessSettingsSchema.safeParse(settingsFromFormData(toFormData(values)));
    expect(result.success).toBe(false);

    const errors = formErrorsFromZod(result.error!);
    expect(errors["hours.tue.close"]).toMatch(/after opening/);
    expect(errors.allowedOrigins).toMatch(/^Line 2:/);
    expect(errors.name).toBeDefined();
  });
});

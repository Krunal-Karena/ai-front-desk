import type { z } from "zod";
import { WEEKDAYS, type BusinessSettings } from "./settings";

/**
 * Glue between the settings <form> and businessSettingsSchema.
 *
 * Form values are a flat record of strings keyed by input `name`, the same shape
 * FormData has. The Server Action sends them back on validation errors so the
 * form keeps what the owner typed (React resets uncontrolled fields after an action).
 */
export type FormValues = Record<string, string>;
export type FormErrors = Record<string, string>;

/** Saved settings → initial form values. Inverse of settingsFromFormData. */
export function settingsToFormValues(settings: BusinessSettings): FormValues {
  const values: FormValues = {
    name: settings.name,
    type: settings.type,
    timezone: settings.timezone,
    appointmentMinutes: String(settings.appointmentMinutes),
    handoffEmail: settings.handoffEmail ?? "",
    handoffPhone: settings.handoffPhone ?? "",
    allowedOrigins: settings.allowedOrigins.join("\n"),
    widgetColor: settings.widgetColor,
    widgetGreeting: settings.widgetGreeting ?? "",
    widgetPosition: settings.widgetPosition,
  };
  for (const day of WEEKDAYS) {
    // The form edits one interval per day; extra intervals (lunch breaks) come later.
    const first = settings.openingHours[day][0];
    if (first) {
      values[`hours.${day}.open`] = first.open;
      values[`hours.${day}.close`] = first.close;
    } else {
      values[`hours.${day}.closed`] = "on";
      values[`hours.${day}.open`] = "09:00";
      values[`hours.${day}.close`] = "17:00";
    }
  }
  return values;
}

/** Submitted FormData → form values (string fields only; drops Next's internal $ACTION_ keys). */
export function formValuesFromFormData(form: FormData): FormValues {
  const values: FormValues = {};
  for (const [key, value] of form.entries()) {
    if (typeof value === "string" && !key.startsWith("$")) values[key] = value;
  }
  return values;
}

/**
 * Zod issues → one message per form field, keyed by input `name`.
 *   ["openingHours","mon",0,"close"] → "hours.mon.close"
 *   ["allowedOrigins", 1]            → "allowedOrigins" ("Line 2: ...")
 */
export function formErrorsFromZod(error: z.ZodError): FormErrors {
  const errors: FormErrors = {};
  for (const issue of error.issues) {
    const [field, ...rest] = issue.path.map(String);
    let key = field ?? "form";
    let message = issue.message;

    if (field === "openingHours") {
      const [day, , part] = rest;
      key = part ? `hours.${day}.${part}` : `hours.${day}.close`;
    } else if (field === "allowedOrigins" && rest[0] !== undefined) {
      message = `Line ${Number(rest[0]) + 1}: ${message}`;
    }

    errors[key] ??= message; // keep the first message per field
  }
  return errors;
}

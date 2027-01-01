import { z } from "zod";
import {
  DEFAULT_WIDGET_COLOR,
  HEX_COLOR_PATTERN,
  MAX_GREETING_CHARS,
  WIDGET_POSITIONS,
} from "@/lib/widget/appearance";

/**
 * Business settings: one Zod schema used by the dashboard form (server-side
 * validation in the Server Action) and as the source of the DB column types.
 * Pure module: safe to import from client and server code.
 */

export const BUSINESS_TYPES = ["clinic", "salon", "restaurant", "other"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

// ── Opening hours ────────────────────────────────────────────────────────────

/** "HH:MM", 24-hour, zero-padded, so plain string comparison orders times correctly. */
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: "Use HH:MM (24-hour)" });

const intervalSchema = z
  .object({ open: timeSchema, close: timeSchema })
  .refine((i) => i.open < i.close, {
    error: "Closing time must be after opening time",
    path: ["close"],
  });

/** A day can have several intervals (e.g. a lunch break); empty array = closed. */
const dayHoursSchema = z
  .array(intervalSchema)
  .max(3)
  .refine(
    (intervals) => {
      const sorted = [...intervals].sort((a, b) => a.open.localeCompare(b.open));
      return sorted.every((interval, i) => i === 0 || sorted[i - 1]!.close <= interval.open);
    },
    { error: "Time ranges overlap" },
  );

export const openingHoursSchema = z.object({
  mon: dayHoursSchema,
  tue: dayHoursSchema,
  wed: dayHoursSchema,
  thu: dayHoursSchema,
  fri: dayHoursSchema,
  sat: dayHoursSchema,
  sun: dayHoursSchema,
});
export type OpeningHours = z.infer<typeof openingHoursSchema>;

export const DEFAULT_OPENING_HOURS: OpeningHours = {
  mon: [{ open: "09:00", close: "17:00" }],
  tue: [{ open: "09:00", close: "17:00" }],
  wed: [{ open: "09:00", close: "17:00" }],
  thu: [{ open: "09:00", close: "17:00" }],
  fri: [{ open: "09:00", close: "17:00" }],
  sat: [],
  sun: [],
};

// ── Timezone ─────────────────────────────────────────────────────────────────

/**
 * IANA names like "America/Chicago", never fixed offsets like "-06:00":
 * offsets change with daylight saving time, names don't.
 */
export const TIMEZONES: readonly string[] = Intl.supportedValuesOf("timeZone");
const timezoneSet = new Set(TIMEZONES);

const timezoneSchema = z
  .string()
  .refine((tz) => timezoneSet.has(tz), { error: "Pick a timezone from the list" });

// ── Allowed widget origins ───────────────────────────────────────────────────

/**
 * Normalizes what an owner types into a web *origin* (scheme://host[:port]),
 * which is exactly what browsers send in the `Origin` header.
 *   "Example.com"                  → "https://example.com"
 *   "https://www.x.com/contact/"   → "https://www.x.com"
 *   "http://localhost:5500"        → "http://localhost:5500"
 * Returns null for anything that isn't an http(s) website address.
 */
export function normalizeOrigin(input: string): string | null {
  const value = input.trim();
  if (!value) return null;

  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (!url.hostname.includes(".") && url.hostname !== "localhost") return null;
  return url.origin;
}

const originSchema = z
  .string()
  .transform((value) => normalizeOrigin(value))
  .pipe(z.string({ error: "Must be a website address like https://example.com" }));

// ── Full settings ────────────────────────────────────────────────────────────

/** Optional form fields: an empty input becomes null before validation. */
const emptyToNull = z
  .string()
  .trim()
  .transform((value) => value || null);

export const businessSettingsSchema = z.object({
  name: z.string().trim().min(2, { error: "At least 2 characters" }).max(100),
  type: z.enum(BUSINESS_TYPES),
  timezone: timezoneSchema,
  openingHours: openingHoursSchema,
  appointmentMinutes: z.coerce
    .number({ error: "Enter a number of minutes" })
    .int()
    .min(10, { error: "At least 10 minutes" })
    .max(240, { error: "At most 240 minutes" }),
  handoffEmail: emptyToNull.pipe(z.email({ error: "Enter a valid email" }).nullable()),
  handoffPhone: emptyToNull.pipe(
    z
      .string()
      .regex(/^\+?[\d\s().-]{7,20}$/, { error: "Enter a valid phone number" })
      .nullable(),
  ),
  allowedOrigins: z
    .array(originSchema)
    .max(20, { error: "At most 20 websites" })
    .transform((origins) => [...new Set(origins)]),
  // Widget look (see src/lib/widget/appearance.ts). Lowercased so "#FFF000" and "#fff000"
  // are the same saved value.
  widgetColor: z
    .string()
    .trim()
    .regex(HEX_COLOR_PATTERN, { error: "Pick a color like #1d4ed8" })
    .transform((color) => color.toLowerCase()),
  widgetGreeting: emptyToNull.pipe(
    z
      .string()
      .max(MAX_GREETING_CHARS, { error: `At most ${MAX_GREETING_CHARS} characters` })
      .nullable(),
  ),
  widgetPosition: z.enum(WIDGET_POSITIONS),
});

export type BusinessSettings = z.output<typeof businessSettingsSchema>;

/**
 * Settings as the DB helpers accept them (createBusiness, updateOwnedBusiness): the widget
 * look may be left out, since its columns have defaults, so code that creates businesses
 * (the demo seed, tests) needn't care about it. The dashboard form always sends all fields.
 */
type WidgetKeys = "widgetColor" | "widgetGreeting" | "widgetPosition";
export type BusinessSettingsInput = Omit<BusinessSettings, WidgetKeys> &
  Partial<Pick<BusinessSettings, WidgetKeys>>;

// ── HTML form → raw object ───────────────────────────────────────────────────

/**
 * Turns the settings form's FormData into the raw shape the schema expects.
 * It doesn't validate; it only reshapes (validation is the schema's job).
 * Hours fields: `hours.mon.closed` (checkbox), `hours.mon.open`, `hours.mon.close`.
 * Origins: a textarea, one per line.
 */
export function settingsFromFormData(form: FormData): unknown {
  const text = (key: string) => String(form.get(key) ?? "");

  const openingHours = Object.fromEntries(
    WEEKDAYS.map((day) => [
      day,
      form.get(`hours.${day}.closed`)
        ? []
        : [{ open: text(`hours.${day}.open`), close: text(`hours.${day}.close`) }],
    ]),
  );

  return {
    name: text("name"),
    type: text("type"),
    timezone: text("timezone"),
    openingHours,
    appointmentMinutes: text("appointmentMinutes"),
    handoffEmail: text("handoffEmail"),
    handoffPhone: text("handoffPhone"),
    allowedOrigins: text("allowedOrigins")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean),
    widgetColor: text("widgetColor") || DEFAULT_WIDGET_COLOR,
    widgetGreeting: text("widgetGreeting"),
    widgetPosition: text("widgetPosition") || "right",
  };
}

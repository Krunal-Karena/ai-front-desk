"use client";

import { useActionState } from "react";
import { BUSINESS_TYPES, WEEKDAYS } from "@/lib/business/settings";
import type { FormValues } from "@/lib/business/settings-form";
import { DEFAULT_WIDGET_COLOR, MAX_GREETING_CHARS } from "@/lib/widget/appearance";
import type { SettingsFormState } from "./actions";

const DAY_LABELS = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
} as const;

const US_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
];

type Props = {
  action: (state: SettingsFormState, formData: FormData) => Promise<SettingsFormState>;
  initialValues: FormValues;
  /** From the server: the browser's own timezone list can differ (hydration mismatch). */
  timezones: readonly string[];
  submitLabel: string;
};

/**
 * Settings form for create and edit. Uncontrolled inputs (`defaultValue`): the
 * browser holds the values and FormData collects them on submit. After an error,
 * the action returns the submitted values; `key` remounts the fields so they show them.
 */
export function BusinessForm({ action, initialValues, timezones, submitLabel }: Props) {
  const [state, formAction, pending] = useActionState(action, {});
  const values = state.values ?? initialValues;
  const errors = state.errors ?? {};
  const v = (name: string) => values[name] ?? "";

  return (
    <form action={formAction} className="flex flex-col gap-6">
      {/* Remount on each result so defaultValue picks up the returned values. */}
      <div key={JSON.stringify(values)} className="flex flex-col gap-6">
        <Section title="Basics">
          <Field label="Business name" error={errors.name}>
            <input name="name" defaultValue={v("name")} required className={input} />
          </Field>
          <Field label="Type" error={errors.type}>
            <select name="type" defaultValue={v("type") || "other"} className={input}>
              {BUSINESS_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type[0]!.toUpperCase() + type.slice(1)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Timezone" error={errors.timezone}>
            <select
              name="timezone"
              defaultValue={v("timezone") || "America/New_York"}
              className={input}
            >
              <optgroup label="United States">
                {US_TIMEZONES.map((tz) => (
                  <option key={tz}>{tz}</option>
                ))}
              </optgroup>
              <optgroup label="All timezones">
                {timezones
                  .filter((tz) => !US_TIMEZONES.includes(tz))
                  .map((tz) => (
                    <option key={tz}>{tz}</option>
                  ))}
              </optgroup>
            </select>
          </Field>
        </Section>

        <Section title="Opening hours">
          <div className="flex flex-col gap-2">
            {WEEKDAYS.map((day) => (
              <div key={day} className="flex flex-wrap items-center gap-3 text-sm">
                <span className="w-24">{DAY_LABELS[day]}</span>
                <input
                  type="time"
                  name={`hours.${day}.open`}
                  defaultValue={v(`hours.${day}.open`)}
                  className={input}
                />
                <span>–</span>
                <input
                  type="time"
                  name={`hours.${day}.close`}
                  defaultValue={v(`hours.${day}.close`)}
                  className={input}
                />
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    name={`hours.${day}.closed`}
                    defaultChecked={Boolean(values[`hours.${day}.closed`])}
                  />
                  Closed
                </label>
                {(errors[`hours.${day}.open`] ?? errors[`hours.${day}.close`]) && (
                  <span className="text-red-600">
                    {errors[`hours.${day}.open`] ?? errors[`hours.${day}.close`]}
                  </span>
                )}
              </div>
            ))}
          </div>
          <Field label="Appointment length (minutes)" error={errors.appointmentMinutes}>
            <input
              type="number"
              name="appointmentMinutes"
              min={10}
              max={240}
              step={5}
              defaultValue={v("appointmentMinutes")}
              className={`${input} w-32`}
            />
          </Field>
        </Section>

        <Section title="Human handoff" hint="Where requests to talk to a person should go.">
          <Field label="Email" error={errors.handoffEmail}>
            <input
              type="email"
              name="handoffEmail"
              defaultValue={v("handoffEmail")}
              className={input}
            />
          </Field>
          <Field label="Phone" error={errors.handoffPhone}>
            <input
              type="tel"
              name="handoffPhone"
              defaultValue={v("handoffPhone")}
              className={input}
            />
          </Field>
        </Section>

        <Section
          title="Allowed websites"
          hint="The widget only works on these sites. One per line, e.g. example.com or http://localhost:5500 for testing."
        >
          <Field label="Websites" error={errors.allowedOrigins}>
            <textarea
              name="allowedOrigins"
              rows={3}
              defaultValue={v("allowedOrigins")}
              className={`${input} font-mono`}
            />
          </Field>
        </Section>

        <Section title="Widget" hint="How the chat looks on your website.">
          <Field label="Brand color" error={errors.widgetColor}>
            <input
              type="color"
              name="widgetColor"
              defaultValue={v("widgetColor") || DEFAULT_WIDGET_COLOR}
              className="h-10 w-20 cursor-pointer rounded-md border border-zinc-300 dark:border-zinc-700"
            />
          </Field>
          <Field label="Greeting (optional)" error={errors.widgetGreeting}>
            <textarea
              name="widgetGreeting"
              rows={2}
              maxLength={MAX_GREETING_CHARS}
              defaultValue={v("widgetGreeting")}
              placeholder="Hi! Ask me about our services, prices, opening hours, or booking an appointment."
              className={input}
            />
          </Field>
          <Field label="Position" error={errors.widgetPosition}>
            <select
              name="widgetPosition"
              defaultValue={v("widgetPosition") || "right"}
              className={`${input} w-48`}
            >
              <option value="right">Bottom right</option>
              <option value="left">Bottom left</option>
            </select>
          </Field>
        </Section>
      </div>

      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={pending}
          className="rounded-md bg-zinc-900 px-4 py-2 text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {pending ? "Saving…" : submitLabel}
        </button>
        {state.message && (
          <p role="status" className={state.saved ? "text-green-700" : "text-red-600"}>
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

const input = "rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900";

function Section(props: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <legend className="px-1 font-medium">{props.title}</legend>
      {props.hint && <p className="text-sm text-zinc-500">{props.hint}</p>}
      {props.children}
    </fieldset>
  );
}

function Field(props: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      {props.label}
      {props.children}
      {props.error && <span className="text-red-600">{props.error}</span>}
    </label>
  );
}

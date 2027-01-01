import type { Metadata } from "next";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { DEFAULT_OPENING_HOURS, TIMEZONES } from "@/lib/business/settings";
import { settingsToFormValues } from "@/lib/business/settings-form";
import { DEFAULT_WIDGET_COLOR } from "@/lib/widget/appearance";
import { createBusinessAction } from "../actions";
import { BusinessForm } from "../business-form";

export const metadata: Metadata = { title: "New business · AI Front Desk" };

const initialValues = settingsToFormValues({
  name: "",
  type: "other",
  timezone: "America/New_York",
  openingHours: DEFAULT_OPENING_HOURS,
  appointmentMinutes: 30,
  handoffEmail: null,
  handoffPhone: null,
  allowedOrigins: [],
  widgetColor: DEFAULT_WIDGET_COLOR,
  widgetGreeting: null,
  widgetPosition: "right",
});

export default function NewBusinessPage() {
  return (
    <>
      <h1 className="text-2xl font-semibold">New business</h1>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <NewBusinessForm />
      </Suspense>
    </>
  );
}

async function NewBusinessForm() {
  await requireUser();
  return (
    <BusinessForm
      action={createBusinessAction}
      initialValues={initialValues}
      timezones={TIMEZONES}
      submitLabel="Create business"
    />
  );
}

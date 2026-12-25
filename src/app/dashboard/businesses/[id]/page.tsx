import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { env } from "@/env";
import { requireUser } from "@/lib/auth/session";
import { TIMEZONES } from "@/lib/business/settings";
import { settingsToFormValues } from "@/lib/business/settings-form";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { updateBusinessAction } from "../actions";
import { BusinessForm } from "../business-form";
import { BusinessTabs } from "./business-tabs";
import { EmbedSnippet } from "./embed-snippet";

export const metadata: Metadata = { title: "Business settings · AI Front Desk" };

export default function BusinessSettingsPage({ params }: PageProps<"/dashboard/businesses/[id]">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      {/* params and the session are request-time data, so they're read inside Suspense. */}
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <BusinessSettings params={params} />
      </Suspense>
    </>
  );
}

async function BusinessSettings({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  // 404 if it doesn't exist *or* belongs to someone else: no way to tell them apart.
  const business = await requireOwnedBusiness(user.id, id);

  const snippet = `<script src="${env.BETTER_AUTH_URL}/widget.js" data-key="${business.publicKey}" async></script>`;

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="settings" />

      <EmbedSnippet publicKey={business.publicKey} snippet={snippet} />

      <BusinessForm
        // Bound on the server, but still untrusted when it comes back (see actions.ts).
        action={updateBusinessAction.bind(null, business.id)}
        initialValues={settingsToFormValues(business)}
        timezones={TIMEZONES}
        submitLabel="Save settings"
      />
    </>
  );
}

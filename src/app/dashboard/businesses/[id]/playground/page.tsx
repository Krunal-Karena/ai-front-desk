import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { indexStats } from "@/lib/db/chunks";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { BusinessTabs } from "../business-tabs";
import { Playground } from "./playground";

export const metadata: Metadata = { title: "Playground · AI Front Desk" };

/**
 * Chat with your own receptionist before visitors do. It calls the same POST /api/chat
 * the widget will use, plus owner-only debug details (retrieved chunks, tokens, cost).
 */
export default function PlaygroundPage({
  params,
}: PageProps<"/dashboard/businesses/[id]/playground">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <PlaygroundLoader params={params} />
      </Suspense>
    </>
  );
}

async function PlaygroundLoader(props: { params: Promise<{ id: string }> }) {
  const { id } = await props.params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const stats = await indexStats(business.id);

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="playground" />
      {stats.total === 0 && (
        <p className="rounded-lg border border-dashed border-zinc-300 p-4 text-sm text-zinc-500 dark:border-zinc-700">
          Nothing is indexed yet, so the assistant can only answer from your settings (hours,
          contact).{" "}
          <Link href={`/dashboard/businesses/${business.id}/sources`} className="underline">
            Add and ingest a source
          </Link>{" "}
          for real answers.
        </p>
      )}
      {/* The public key is public by design (it's in the widget's <script> tag). */}
      <Playground publicKey={business.publicKey} />
    </>
  );
}

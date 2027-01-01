import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { CONVERSATIONS_PAGE_SIZE, listConversations } from "@/lib/db/transcripts";
import { formatUsd, formatWhen } from "@/lib/metrics/format";
import { BusinessTabs } from "../business-tabs";

export const metadata: Metadata = { title: "Conversations · AI Front Desk" };

/**
 * Every chat with this business's receptionist, most recently active first. Each row opens
 * the full transcript. Pages back with `?before=<last activity>` (keyset pagination).
 */
export default function ConversationsPage({
  params,
  searchParams,
}: PageProps<"/dashboard/businesses/[id]/conversations">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <Conversations params={params} searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Conversations(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await props.params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const before = parseBefore((await props.searchParams).before);
  const rows = await listConversations(business.id, { before });
  const base = `/dashboard/businesses/${business.id}/conversations`;
  const last = rows.at(-1);

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="conversations" />
      <p className="text-sm text-zinc-500">
        Times in {business.timezone}. Cost includes the model and the question embeddings.
      </p>

      {rows.length === 0 ? (
        <p className="text-zinc-500">
          {before ? "No older conversations." : "No conversations yet."}
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {rows.map((row) => (
            <li key={row.id}>
              <Link
                href={`${base}/${row.id}`}
                className="flex flex-col gap-1 p-3 hover:bg-zinc-50 dark:hover:bg-zinc-900"
              >
                <span className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-medium">{row.leadName ?? "Anonymous visitor"}</span>
                  {row.handoffRequestedAt && (
                    <span className="rounded bg-amber-100 px-1.5 text-xs text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                      asked for a person
                    </span>
                  )}
                  <span className="ml-auto text-xs text-zinc-500">
                    {formatWhen(row.lastActivityAt, business.timezone)}
                  </span>
                </span>
                <span className="truncate text-sm text-zinc-700 dark:text-zinc-300">
                  {row.firstMessage ?? "(no messages)"}
                </span>
                <span className="text-xs text-zinc-500">
                  {row.visitorMessages} {row.visitorMessages === 1 ? "message" : "messages"} ·{" "}
                  {formatUsd(row.unpricedCalls > 0 ? null : (row.costUsd ?? 0))} · started{" "}
                  {formatWhen(row.startedAt, business.timezone)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <nav className="flex gap-4 text-sm">
        {before && (
          <Link href={base} className="underline">
            ← Newest
          </Link>
        )}
        {last && rows.length === CONVERSATIONS_PAGE_SIZE && (
          <Link
            href={`${base}?before=${encodeURIComponent(last.lastActivityAt.toISOString())}`}
            className="underline"
          >
            Older →
          </Link>
        )}
      </nav>
    </>
  );
}

/** `?before=` is user-editable: anything that isn't a valid date means "from the newest". */
function parseBefore(value: string | string[] | undefined): Date | undefined {
  if (typeof value !== "string") return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

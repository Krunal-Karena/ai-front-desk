import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { listSources } from "@/lib/db/sources";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { BusinessTabs } from "../business-tabs";
import {
  addFaqSourceAction,
  addUrlSourceAction,
  deleteSourceAction,
  uploadFileSourceAction,
} from "./actions";
import { DeleteSourceButton } from "./delete-source-button";
import { SourceForms } from "./source-forms";

export const metadata: Metadata = { title: "Knowledge sources · AI Front Desk" };

export default function SourcesPage({ params }: PageProps<"/dashboard/businesses/[id]/sources">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <Sources params={params} />
      </Suspense>
    </>
  );
}

async function Sources({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const items = await listSources(user.id, business.id);

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="sources" />

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">
          Sources <span className="text-zinc-500">({items.length})</span>
        </h2>
        {items.length === 0 ? (
          <p className="rounded-lg border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">
            Nothing yet. Add the business website, paste FAQs, or upload a document below.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {items.map((source) => (
              <li key={source.id} className="flex items-center justify-between gap-4 p-3">
                <div className="flex min-w-0 flex-col">
                  <span className="truncate font-medium">{source.title}</span>
                  <span className="text-xs text-zinc-500">
                    {TYPE_LABELS[source.type]}
                    {source.byteSize !== null && ` · ${formatBytes(source.byteSize)}`}
                    {source.contentChars !== null &&
                      ` · ${source.contentChars.toLocaleString("en-US")} characters`}
                    {` · added ${source.createdAt.toLocaleDateString("en-US", { dateStyle: "medium" })}`}
                  </span>
                  {source.error && <span className="text-xs text-red-600">{source.error}</span>}
                </div>
                <div className="flex shrink-0 items-center gap-4">
                  <StatusBadge status={source.status} />
                  <DeleteSourceButton
                    title={source.title}
                    onDelete={deleteSourceAction.bind(null, business.id, source.id)}
                  />
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">Add a source</h2>
        <SourceForms
          addUrl={addUrlSourceAction.bind(null, business.id)}
          addFaq={addFaqSourceAction.bind(null, business.id)}
          uploadFile={uploadFileSourceAction.bind(null, business.id)}
        />
      </section>
    </>
  );
}

const TYPE_LABELS = { url: "Website", faq: "Text", file: "File" } as const;

const STATUS_STYLES = {
  pending: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  processing: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  ready: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-300",
  failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
} as const;

function StatusBadge({ status }: { status: keyof typeof STATUS_STYLES }) {
  return (
    <span className={`rounded-full px-2 py-0.5 text-xs capitalize ${STATUS_STYLES[status]}`}>
      {status}
    </span>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

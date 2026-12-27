import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { listLatestJobs, type LatestJob } from "@/lib/db/ingestion";
import { listSources } from "@/lib/db/sources";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { isActive } from "@/lib/ingestion/status";
import { BusinessTabs } from "../business-tabs";
import {
  addFaqSourceAction,
  addUrlSourceAction,
  deleteSourceAction,
  ingestStepAction,
  startIngestionAction,
  uploadFileSourceAction,
} from "./actions";
import { DeleteSourceButton } from "./delete-source-button";
import { IngestionRunner } from "./ingestion-runner";
import { SourceForms } from "./source-forms";

export const metadata: Metadata = { title: "Knowledge sources · AI Front Desk" };

// Applies to this page's Server Actions too: one ingestion step must fit in it.
export const maxDuration = 60;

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
  const [items, jobs] = await Promise.all([
    listSources(user.id, business.id),
    listLatestJobs(user.id, business.id),
  ]);
  const jobBySource = new Map(jobs.map((job) => [job.sourceId, job]));
  const anyActive = jobs.some((job) => isActive(job.status));

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="sources" />

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">
          Sources <span className="text-zinc-500">({items.length})</span>
        </h2>
        {anyActive && <IngestionRunner runStep={ingestStepAction.bind(null, business.id)} />}
        {items.length === 0 ? (
          <p className="rounded-lg border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500 dark:border-zinc-700">
            Nothing yet. Add the business website, paste FAQs, or upload a document below.
          </p>
        ) : (
          <ul className="divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {items.map((source) => {
              const job = jobBySource.get(source.id);
              const running = job ? isActive(job.status) : false;
              return (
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
                    {job && <JobProgress job={job} />}
                    {source.error && <span className="text-xs text-red-600">{source.error}</span>}
                  </div>
                  <div className="flex shrink-0 items-center gap-4">
                    <StatusBadge status={source.status} />
                    <form action={startIngestionAction.bind(null, business.id, source.id)}>
                      <button
                        type="submit"
                        disabled={running}
                        className="text-sm text-zinc-600 hover:underline disabled:cursor-not-allowed disabled:opacity-50 dark:text-zinc-400"
                      >
                        {job ? "Re-ingest" : "Ingest"}
                      </button>
                    </form>
                    <DeleteSourceButton
                      title={source.title}
                      onDelete={deleteSourceAction.bind(null, business.id, source.id)}
                    />
                  </div>
                </li>
              );
            })}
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

/** One line of progress for the source's latest job, e.g. "Indexing · 12 pages done". */
function JobProgress({ job }: { job: LatestJob }) {
  const parts: string[] = [];
  switch (job.status) {
    case "queued":
      parts.push("Waiting to start");
      break;
    case "crawling":
      parts.push(`Reading the website · ${job.pagesFound} pages found`);
      break;
    case "embedding":
      parts.push(`Indexing · ${job.pagesEmbedded} pages done`);
      break;
    case "done":
      parts.push(
        `${job.pagesFound} pages · ${job.pagesEmbedded} indexed, ${job.pagesUnchanged} unchanged`,
      );
      if (job.pagesRemoved) parts.push(`${job.pagesRemoved} removed`);
      break;
    case "failed":
      parts.push("Ingestion failed");
      break;
  }
  if (job.pagesSkipped) parts.push(`${job.pagesSkipped} skipped`);
  if (isActive(job.status) && job.attempts > 0 && job.error) {
    parts.push(`retrying (${job.error})`);
  }
  return <span className="text-xs text-zinc-500">{parts.join(" · ")}</span>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

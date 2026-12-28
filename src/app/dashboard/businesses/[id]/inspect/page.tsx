import type { Metadata } from "next";
import Form from "next/form";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/session";
import { indexStats, type IndexStats } from "@/lib/db/chunks";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { EMBEDDING_MODEL } from "@/lib/embeddings/models";
import { RETRIEVAL } from "@/lib/rag/config";
import { INSPECT_K_OPTIONS, parseInspectParams } from "@/lib/rag/inspect-params";
import { retrieve, type RetrievedChunk } from "@/lib/rag/retrieve";
import { BusinessTabs } from "../business-tabs";

export const metadata: Metadata = { title: "Inspect index · AI Front Desk" };

/**
 * A debug view of retrieval: type a question, see which chunks the assistant would
 * get and how well each one scored. A GET form (`?q=…&k=…`), so a query can be
 * bookmarked or re-run while tuning; the owner check below still guards it.
 */
export default function InspectPage({
  params,
  searchParams,
}: PageProps<"/dashboard/businesses/[id]/inspect">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <Inspect params={params} searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Inspect(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await props.params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const { query, k } = parseInspectParams(await props.searchParams);
  const stats = await indexStats(business.id);

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="inspect" />

      <IndexSummary stats={stats} businessId={business.id} />

      <Form action="" className="flex flex-col gap-2 sm:flex-row sm:items-end">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          <span className="font-medium">Ask what a visitor might ask</span>
          <input
            name="q"
            defaultValue={query}
            maxLength={RETRIEVAL.maxQueryChars}
            placeholder="Are you open on Saturdays?"
            required
            className="rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Top k</span>
          <select
            name="k"
            defaultValue={String(k)}
            className="rounded-md border border-zinc-300 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900"
          >
            {INSPECT_K_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <button
          type="submit"
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900"
        >
          Search
        </button>
      </Form>

      {query && <Results businessId={business.id} query={query} k={k} />}
    </>
  );
}

function IndexSummary({ stats, businessId }: { stats: IndexStats; businessId: string }) {
  if (stats.total === 0) {
    return (
      <p className="rounded-lg border border-dashed border-zinc-300 p-4 text-sm text-zinc-500 dark:border-zinc-700">
        Nothing is indexed yet.{" "}
        <Link href={`/dashboard/businesses/${businessId}/sources`} className="underline">
          Add and ingest a source
        </Link>{" "}
        first.
      </p>
    );
  }
  const current = stats.byModel.find((row) => row.model === EMBEDDING_MODEL)?.chunks ?? 0;
  const stale = stats.byModel.filter((row) => row.model !== EMBEDDING_MODEL);
  return (
    <div className="flex flex-col gap-1 text-sm text-zinc-600 dark:text-zinc-400">
      <p>
        {plural(current, "chunk")} searchable · embedded with <code>{EMBEDDING_MODEL}</code> ·
        minimum score {RETRIEVAL.minScore.toFixed(2)}
      </p>
      {stale.map((row) => (
        <p key={row.model} className="text-amber-700 dark:text-amber-400">
          {plural(row.chunks, "chunk")} embedded with <code>{row.model}</code> ignored (vectors from
          another model can&apos;t be compared). Re-ingest those sources to include them.
        </p>
      ))}
    </div>
  );
}

async function Results(props: { businessId: string; query: string; k: number }) {
  let result;
  try {
    // Same call and threshold the chat will use; belowThreshold shows what it cuts off.
    result = await retrieve({ businessId: props.businessId, query: props.query, k: props.k });
  } catch (error) {
    return (
      <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
        Search failed: {error instanceof Error ? error.message : "unknown error"}
      </p>
    );
  }

  const { chunks: kept, belowThreshold: dropped, usage } = result;
  const all = [...kept, ...dropped];

  return (
    <section className="flex flex-col gap-3">
      {all.length === 0 ? (
        <p className="text-sm text-zinc-500">No chunks in the index to compare against.</p>
      ) : kept.length === 0 ? (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">
          No chunk scored {RETRIEVAL.minScore.toFixed(2)} or higher. The assistant would say it
          doesn&apos;t have that information and offer to connect the visitor with staff, rather
          than guess from weak matches.
        </p>
      ) : (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {kept.length} of {plural(all.length, "chunk")} would be sent to the assistant.
        </p>
      )}

      <ol className="flex flex-col gap-2">
        {kept.map((chunk, i) => (
          <ChunkCard key={chunk.id} rank={i + 1} chunk={chunk} />
        ))}
        {dropped.length > 0 && kept.length > 0 && (
          <li className="flex items-center gap-2 text-xs text-zinc-500">
            <span className="h-px flex-1 bg-zinc-300 dark:bg-zinc-700" />
            below {RETRIEVAL.minScore.toFixed(2)}: not sent
            <span className="h-px flex-1 bg-zinc-300 dark:bg-zinc-700" />
          </li>
        )}
        {dropped.map((chunk, i) => (
          <ChunkCard key={chunk.id} rank={kept.length + i + 1} chunk={chunk} dimmed />
        ))}
      </ol>

      <p className="text-xs text-zinc-500">
        Embedding the question: {usage.inputTokens} tokens · ${usage.costUsd.toFixed(8)} ·{" "}
        {Math.round(usage.latencyMs)} ms
      </p>
    </section>
  );
}

function ChunkCard(props: { rank: number; chunk: RetrievedChunk; dimmed?: boolean }) {
  const { chunk } = props;
  // Pages: the URL on top, the title/heading trail below. Faq/file sources have no URL,
  // so their title goes on top and only the heading trail (if any) below.
  const trail = chunk.headingPath.join(" › ") || (chunk.sourceUrl ? chunk.title : "");
  return (
    <li
      className={`flex flex-col gap-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-800 ${props.dimmed ? "opacity-60" : ""}`}
    >
      <div className="flex items-center gap-3 text-sm">
        <span className="text-zinc-500">#{props.rank}</span>
        <ScoreBar score={chunk.score} />
        <span className="min-w-0 truncate text-zinc-600 dark:text-zinc-400">
          {chunk.sourceUrl ? (
            <a href={chunk.sourceUrl} target="_blank" rel="noreferrer" className="hover:underline">
              {chunk.sourceUrl}
            </a>
          ) : (
            chunk.title
          )}
        </span>
      </div>
      <p className="text-xs text-zinc-500">
        {trail && `${trail} · `}
        {plural(chunk.tokenCount, "token")}
      </p>
      <p className="text-sm whitespace-pre-wrap">{chunk.content}</p>
    </li>
  );
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
}

function ScoreBar({ score }: { score: number }) {
  const width = Math.max(0, Math.min(1, score)) * 100;
  return (
    <span className="flex shrink-0 items-center gap-2" title="Cosine similarity">
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
        <span
          className="block h-full bg-zinc-900 dark:bg-zinc-100"
          style={{ width: `${width}%` }}
        />
      </span>
      <span className="font-mono tabular-nums">{score.toFixed(3)}</span>
    </span>
  );
}

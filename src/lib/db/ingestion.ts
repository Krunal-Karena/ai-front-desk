import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { ACTIVE_STATUSES } from "@/lib/ingestion/status";
import { db } from "./client";
import {
  businesses,
  chunks,
  ingestionJobs,
  sourcePages,
  sources,
  type IngestionJob,
  type Source,
  type SourcePage,
} from "./schema";

/**
 * Database side of ingestion jobs: creating, claiming and finishing jobs, and the
 * per-page bookkeeping (content hashes) that lets a re-run skip unchanged pages.
 * The step logic itself lives in src/lib/ingestion/job.ts.
 */

const uuid = z.uuid();

// ─── Starting jobs ───────────────────────────────────────────────────────────

/**
 * Queues a job for a source, or returns the one already running: the partial unique index
 * allows one unfinished job per source, so double-clicking "Ingest" can't start two.
 */
export async function queueIngestion(businessId: string, sourceId: string): Promise<IngestionJob> {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(ingestionJobs)
      .values({ businessId, sourceId })
      .onConflictDoNothing()
      .returning();
    await tx
      .update(sources)
      .set({ status: "processing", error: null })
      .where(and(eq(sources.id, sourceId), eq(sources.businessId, businessId)));
    if (created) return created;

    const [active] = await tx
      .select()
      .from(ingestionJobs)
      .where(
        and(eq(ingestionJobs.sourceId, sourceId), inArray(ingestionJobs.status, ACTIVE_STATUSES)),
      );
    return active!;
  });
}

/** Dashboard entry point: only for a source of a business the user owns. */
export async function queueIngestionForOwner(
  userId: string,
  businessId: string,
  sourceId: string,
): Promise<IngestionJob | null> {
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(sourceId).success) return null;
  const [owned] = await db
    .select({ id: sources.id })
    .from(sources)
    .innerJoin(businesses, eq(businesses.id, sources.businessId))
    .where(
      and(
        eq(sources.id, sourceId),
        eq(sources.businessId, businessId),
        eq(businesses.ownerId, userId),
      ),
    );
  if (!owned) return null;
  return queueIngestion(businessId, sourceId);
}

// ─── Claiming and saving steps ───────────────────────────────────────────────

/**
 * Takes the next job that has work and isn't being run by someone else, and leases it.
 *
 * `FOR UPDATE SKIP LOCKED` is the standard way to use Postgres as a job queue: if two
 * steps (say the dashboard and the cron) look at the same moment, the second one skips the
 * row the first has locked instead of waiting for it or taking it too. The lease
 * (`locked_until`) then keeps the job ours after this short transaction ends; if our
 * function crashes, the lease simply expires and another step picks the job up.
 *
 * Ordered by `updated_at`, so jobs take turns: each step touches the row and sends the job
 * to the back of the line.
 */
export async function claimNextJob(options: {
  businessId?: string;
  leaseMs: number;
}): Promise<IngestionJob | null> {
  if (options.businessId !== undefined && !uuid.safeParse(options.businessId).success) return null;

  return db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: ingestionJobs.id })
      .from(ingestionJobs)
      .where(
        and(
          inArray(ingestionJobs.status, ACTIVE_STATUSES),
          or(isNull(ingestionJobs.lockedUntil), lt(ingestionJobs.lockedUntil, sql`now()`)),
          options.businessId ? eq(ingestionJobs.businessId, options.businessId) : undefined,
        ),
      )
      .orderBy(asc(ingestionJobs.updatedAt))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!next) return null;

    const [claimed] = await tx
      .update(ingestionJobs)
      .set({ lockedUntil: sql`now() + ${`${options.leaseMs} milliseconds`}::interval` })
      .where(eq(ingestionJobs.id, next.id))
      .returning();
    return claimed ?? null;
  });
}

export type JobProgress = Partial<
  Pick<
    IngestionJob,
    | "status"
    | "crawlState"
    | "pagesFound"
    | "pagesSkipped"
    | "pagesEmbedded"
    | "pagesUnchanged"
    | "pagesRemoved"
    | "chunksWritten"
    | "attempts"
    | "error"
  >
>;

/**
 * Saves a step's progress and releases the lease. `retryAfterMs` keeps the job leased a
 * little longer after a failed step, so the retry doesn't fire instantly.
 */
export async function saveJobProgress(
  jobId: string,
  progress: JobProgress,
  retryAfterMs = 0,
): Promise<void> {
  await db
    .update(ingestionJobs)
    .set({
      ...progress,
      lockedUntil:
        retryAfterMs > 0 ? sql`now() + ${`${retryAfterMs} milliseconds`}::interval` : null,
    })
    .where(eq(ingestionJobs.id, jobId));
}

/** Ends a job and sets its source's status to match, in one transaction. */
export async function finishJob(
  job: Pick<IngestionJob, "id" | "sourceId">,
  outcome:
    | { status: "done"; progress?: JobProgress }
    | { status: "failed"; error: string; progress?: JobProgress },
): Promise<void> {
  const error = outcome.status === "failed" ? outcome.error : null;
  await db.transaction(async (tx) => {
    await tx
      .update(ingestionJobs)
      .set({
        ...outcome.progress,
        status: outcome.status,
        error,
        crawlState: null, // the queue isn't needed any more
        lockedUntil: null,
        finishedAt: sql`now()`,
      })
      .where(eq(ingestionJobs.id, job.id));
    await tx
      .update(sources)
      .set({ status: outcome.status === "done" ? "ready" : "failed", error })
      .where(eq(sources.id, job.sourceId));
  });
}

export async function getJobSource(job: Pick<IngestionJob, "sourceId" | "businessId">) {
  const [source] = await db
    .select()
    .from(sources)
    .where(and(eq(sources.id, job.sourceId), eq(sources.businessId, job.businessId)));
  return (source ?? null) as Source | null;
}

// ─── Pages ───────────────────────────────────────────────────────────────────

export type PageInput = { url: string | null; title: string; text: string; contentHash: string };

/**
 * What a page's stored chunks were made from, saved as `embedded_hash`: the embedding model
 * *and* the content hash. Both matter. New text needs new vectors, and so does a new model,
 * because vectors from different models can't be compared (retrieval ignores old ones).
 */
export function embeddedKey(embeddingModel: string, contentHash: string): string {
  return `${embeddingModel}:${contentHash}`;
}

/**
 * Inserts or updates a page and marks it as seen by this job.
 * Returns whether its stored chunks are still current: same content, same model.
 */
export async function upsertPage(
  job: Pick<IngestionJob, "id" | "businessId" | "sourceId">,
  page: PageInput,
  embeddingModel: string,
): Promise<{ unchanged: boolean }> {
  const [row] = await db
    .insert(sourcePages)
    .values({ ...page, businessId: job.businessId, sourceId: job.sourceId, lastJobId: job.id })
    .onConflictDoUpdate({
      target: [sourcePages.sourceId, sourcePages.url],
      set: { title: page.title, text: page.text, contentHash: page.contentHash, lastJobId: job.id },
    })
    .returning({ embeddedHash: sourcePages.embeddedHash });
  return { unchanged: row?.embeddedHash === embeddedKey(embeddingModel, page.contentHash) };
}

/** Pages with no chunks for their current content and model (new, changed, or model switched). */
export async function pagesNeedingEmbedding(
  job: Pick<IngestionJob, "businessId" | "sourceId">,
  embeddingModel: string,
  limit: number,
): Promise<SourcePage[]> {
  return db
    .select()
    .from(sourcePages)
    .where(
      and(
        eq(sourcePages.businessId, job.businessId),
        eq(sourcePages.sourceId, job.sourceId),
        // Same formula as embeddedKey(), in SQL.
        sql`${sourcePages.embeddedHash} is distinct from (${embeddingModel}::text || ':' || ${sourcePages.contentHash})`,
      ),
    )
    .orderBy(asc(sourcePages.url))
    .limit(limit);
}

export async function markPageEmbedded(
  pageId: string,
  embeddingModel: string,
  contentHash: string,
): Promise<void> {
  await db
    .update(sourcePages)
    .set({ embeddedHash: embeddedKey(embeddingModel, contentHash) })
    .where(eq(sourcePages.id, pageId));
}

/**
 * After a complete crawl: pages this job didn't see are gone from the site. Delete them and
 * their chunks, so the assistant stops citing pages that no longer exist.
 */
export async function removePagesNotSeen(
  job: Pick<IngestionJob, "id" | "businessId" | "sourceId">,
): Promise<number> {
  return db.transaction(async (tx) => {
    const removed = await tx
      .delete(sourcePages)
      .where(
        and(
          eq(sourcePages.businessId, job.businessId),
          eq(sourcePages.sourceId, job.sourceId),
          ne(sourcePages.lastJobId, job.id),
        ),
      )
      .returning({ url: sourcePages.url });

    const urls = removed.map((page) => page.url).filter((url): url is string => url !== null);
    if (urls.length > 0) {
      await tx
        .delete(chunks)
        .where(
          and(
            eq(chunks.businessId, job.businessId),
            eq(chunks.sourceId, job.sourceId),
            inArray(chunks.sourceUrl, urls),
          ),
        );
    }
    return removed.length;
  });
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

/** The latest job of each source of a business the user owns. */
export async function listLatestJobs(userId: string, businessId: string) {
  if (!uuid.safeParse(businessId).success) return [];
  return db
    .selectDistinctOn([ingestionJobs.sourceId], {
      id: ingestionJobs.id,
      sourceId: ingestionJobs.sourceId,
      status: ingestionJobs.status,
      pagesFound: ingestionJobs.pagesFound,
      pagesSkipped: ingestionJobs.pagesSkipped,
      pagesEmbedded: ingestionJobs.pagesEmbedded,
      pagesUnchanged: ingestionJobs.pagesUnchanged,
      pagesRemoved: ingestionJobs.pagesRemoved,
      chunksWritten: ingestionJobs.chunksWritten,
      attempts: ingestionJobs.attempts,
      error: ingestionJobs.error,
      finishedAt: ingestionJobs.finishedAt,
    })
    .from(ingestionJobs)
    .innerJoin(businesses, eq(businesses.id, ingestionJobs.businessId))
    .where(and(eq(ingestionJobs.businessId, businessId), eq(businesses.ownerId, userId)))
    .orderBy(ingestionJobs.sourceId, desc(ingestionJobs.createdAt));
}

export type LatestJob = Awaited<ReturnType<typeof listLatestJobs>>[number];

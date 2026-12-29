import "server-only";
import { createHash } from "node:crypto";
import { savePageChunks, type EmbeddedChunk } from "@/lib/db/chunks";
import {
  claimNextJob,
  finishJob,
  getJobSource,
  markPageEmbedded,
  pagesNeedingEmbedding,
  removePagesNotSeen,
  saveJobProgress,
  upsertPage,
  type JobProgress,
} from "@/lib/db/ingestion";
import type { IngestionJob } from "@/lib/db/schema";
import { getEmbeddingProvider, type EmbeddingProvider } from "@/lib/embeddings";
import { withEmbeddingLogging } from "@/lib/embeddings/logging";
import { chunkDocument, embeddingInput } from "./chunk";
import { CRAWL_LIMITS, crawlNext, hasMore, startCrawl, type CrawlDeps } from "./crawl";
import { safeFetch } from "./safe-fetch";

/**
 * Runs ingestion jobs one small step at a time.
 *
 * Why steps: on Vercel a function call is cut off after a time limit, and crawling plus
 * embedding a 30-page site can take minutes (we wait 500 ms between pages to be polite).
 * So no call tries to do it all. Each call claims a job, does a few seconds of work, saves
 * where it got to in the job row, and returns. The next call, from the dashboard's loop or
 * the cron, carries on. A crash loses at most one step, which is simply redone.
 *
 * Every step is safe to repeat (idempotent): pages are upserted by URL, chunks are replaced
 * per page, and a page is only marked embedded after its chunks are stored.
 */

export type IngestionDeps = {
  crawl: CrawlDeps;
  /**
   * The crawl reads only `.model` (to tell whether stored chunks are current); only the
   * embed step calls `.embed()`. So a missing API key fails the embed step, not the crawl.
   */
  embedder: () => EmbeddingProvider;
  now: () => number;
};

export const STEP_LIMITS = {
  /** Pages fetched per crawling step... */
  crawlPagesPerStep: 5,
  /** ...unless this much time has passed: don't start another fetch after it. */
  crawlBudgetMs: 15_000,
  /** Pages chunked + embedded per step (one embeddings request). */
  embedPagesPerStep: 10,
  /** How long a claimed job stays ours. Longer than any step can take. */
  leaseMs: 120_000,
  /** Failed steps in a row before the job is marked failed. */
  maxAttempts: 3,
  /** Wait before retrying a failed step: this × attempt number. */
  retryDelayMs: 10_000,
};

const defaultDeps: IngestionDeps = {
  crawl: {
    fetch: safeFetch,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    limits: CRAWL_LIMITS,
  },
  embedder: getEmbeddingProvider,
  now: () => Date.now(),
};

/** A problem retrying can't fix (e.g. the site has no readable pages): fail at once. */
export class PermanentJobError extends Error {}

export type StepResult = {
  jobId: string;
  sourceId: string;
  status: IngestionJob["status"];
  error: string | null;
};

/**
 * Runs one step of the next job that has work (only this business's jobs if given).
 * Returns null when there's nothing to do.
 */
export async function runIngestionStep(
  filter: { businessId?: string } = {},
  deps: IngestionDeps = defaultDeps,
): Promise<StepResult | null> {
  const job = await claimNextJob({ businessId: filter.businessId, leaseMs: STEP_LIMITS.leaseMs });
  if (!job) return null;
  const result = (status: StepResult["status"], error: string | null = null): StepResult => ({
    jobId: job.id,
    sourceId: job.sourceId,
    status,
    error,
  });

  try {
    const outcome = await advance(job, deps);
    if (outcome.status === "done") {
      await finishJob(job, { status: "done", progress: outcome.progress });
      return result("done");
    }
    await saveJobProgress(job.id, { ...outcome.progress, status: outcome.status, attempts: 0 });
    return result(outcome.status);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const attempts = job.attempts + 1;
    if (error instanceof PermanentJobError || attempts >= STEP_LIMITS.maxAttempts) {
      await finishJob(job, { status: "failed", error: message });
      return result("failed", message);
    }
    // Keep the job, note the problem, and let it rest before the retry.
    await saveJobProgress(
      job.id,
      { attempts, error: message },
      STEP_LIMITS.retryDelayMs * attempts,
    );
    return result(job.status, message);
  }
}

type Outcome = { status: IngestionJob["status"]; progress: JobProgress };

function advance(job: IngestionJob, deps: IngestionDeps): Promise<Outcome> {
  switch (job.status) {
    case "queued":
      return startJob(job, deps);
    case "crawling":
      return crawlStep(job, deps);
    case "embedding":
      return embedStep(job, deps);
    default:
      throw new Error(`Job ${job.id} is already ${job.status}`);
  }
}

/** queued → crawling (website) or → embedding (faq/file: the text is already here). */
async function startJob(job: IngestionJob, deps: IngestionDeps): Promise<Outcome> {
  const source = await getJobSource(job);
  if (!source) throw new PermanentJobError("The source no longer exists.");

  if (source.type === "url") {
    if (!source.url) throw new PermanentJobError("Website source has no URL.");
    const crawlState = await startCrawl(source.url, deps.crawl);
    return { status: "crawling", progress: { crawlState } };
  }

  const text = source.content ?? "";
  const { unchanged } = await upsertPage(
    job,
    { url: null, title: source.title, text, contentHash: contentHash(source.title, text) },
    deps.embedder().model,
  );
  return { status: "embedding", progress: { pagesFound: 1, pagesUnchanged: unchanged ? 1 : 0 } };
}

/** Fetches a few pages, stores their text and hash. At the end of the site → embedding. */
async function crawlStep(job: IngestionJob, deps: IngestionDeps): Promise<Outcome> {
  const state = job.crawlState;
  if (!state) throw new PermanentJobError("Crawl state is missing.");
  const started = deps.now();
  const progress = {
    pagesFound: job.pagesFound,
    pagesSkipped: job.pagesSkipped,
    pagesUnchanged: job.pagesUnchanged,
    error: job.error,
  };

  for (let i = 0; i < STEP_LIMITS.crawlPagesPerStep; i++) {
    if (deps.now() - started > STEP_LIMITS.crawlBudgetMs) break;
    const step = await crawlNext(state, deps.crawl);
    if (!step) break;
    if (step.kind === "skipped") {
      progress.pagesSkipped++;
      progress.error = `Skipped ${step.url}: ${step.reason}`; // latest problem, for the owner
      continue;
    }
    const { page } = step;
    const { unchanged } = await upsertPage(
      job,
      {
        url: page.url,
        title: page.title,
        text: page.text,
        contentHash: contentHash(page.title, page.text),
      },
      deps.embedder().model,
    );
    progress.pagesFound++;
    if (unchanged) progress.pagesUnchanged++;
  }

  if (hasMore(state, deps.crawl.limits)) {
    return { status: "crawling", progress: { ...progress, crawlState: state } };
  }

  // The crawl is complete.
  if (progress.pagesFound === 0) {
    // Don't wipe a working index because the site was down or blocked us today.
    throw new PermanentJobError(
      `No readable pages found on the site. ${progress.error ?? ""}`.trim(),
    );
  }
  const pagesRemoved = await removePagesNotSeen(job);
  return { status: "embedding", progress: { ...progress, pagesRemoved, crawlState: null } };
}

/** Chunks + embeds a few new or changed pages. None left → done. */
async function embedStep(job: IngestionJob, deps: IngestionDeps): Promise<Outcome> {
  // Logged: each step's embeddings call shows up in llm_calls with its tokens and cost.
  const embedder = withEmbeddingLogging(deps.embedder(), { businessId: job.businessId });
  const pages = await pagesNeedingEmbedding(job, embedder.model, STEP_LIMITS.embedPagesPerStep);
  if (pages.length === 0) return { status: "done", progress: {} };

  const pageChunks = pages.map((page) =>
    chunkDocument({ sourceUrl: page.url, title: page.title, text: page.text }),
  );

  // One embeddings call for all chunks of these pages (the provider batches if needed).
  const { vectors } = await embedder.embed(pageChunks.flat().map(embeddingInput));

  let next = 0;
  let chunksWritten = 0;
  for (const [i, page] of pages.entries()) {
    const embedded: EmbeddedChunk[] = pageChunks[i]!.map((chunk) => ({
      ...chunk,
      embedding: vectors[next++]!,
    }));
    const saved = await savePageChunks({
      businessId: job.businessId,
      sourceId: job.sourceId,
      sourceUrl: page.url,
      embeddingModel: embedder.model,
      chunks: embedded,
    });
    if (!saved.ok) throw new PermanentJobError("The source no longer exists.");
    // Only now: if we crashed before this line, the page is simply embedded again.
    await markPageEmbedded(page.id, embedder.model, page.contentHash);
    chunksWritten += embedded.length;
  }

  return {
    status: "embedding",
    progress: {
      pagesEmbedded: job.pagesEmbedded + pages.length,
      chunksWritten: job.chunksWritten + chunksWritten,
    },
  };
}

/**
 * Fingerprint of a page's content. Same text → same hash, so a re-crawl can tell "unchanged"
 * without comparing whole pages, and skip paying to embed it again.
 */
export function contentHash(title: string, text: string): string {
  return createHash("sha256").update(title).update("\n").update(text).digest("hex");
}

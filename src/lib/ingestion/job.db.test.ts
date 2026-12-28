import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { countChunks } from "@/lib/db/chunks";
import { db } from "@/lib/db/client";
import { claimNextJob, queueIngestion, queueIngestionForOwner } from "@/lib/db/ingestion";
import { chunks, ingestionJobs, sourcePages, sources, user } from "@/lib/db/schema";
import { addSource } from "@/lib/db/sources";
import { createBusiness } from "@/lib/db/tenant";
import { fakeEmbeddingProvider } from "../../../test/fixtures/fake-embeddings";
import type { FixtureResponse } from "../../../test/fixtures/sites/dental-site";
import { fixtureFetch } from "../../../test/fixtures/sites/fixture-fetch";
import { CRAWL_LIMITS } from "./crawl";
import { runIngestionStep, STEP_LIMITS, type IngestionDeps } from "./job";

const ORIGIN = "https://harbor-salon.example";

/** A fictional 30-page site: a home page linking to 29 service pages. */
function makeSite(pageCount = 30): Record<string, FixtureResponse> {
  const html = (title: string, body: string): FixtureResponse => ({
    status: 200,
    contentType: "text/html",
    body: `<!doctype html><html><head><title>${title}</title></head><body><main>
      <h1>${title}</h1>${body}</main></body></html>`,
  });
  const site: Record<string, FixtureResponse> = {};
  const links = [];
  for (let i = 1; i < pageCount; i++) {
    site[`/service-${i}`] = html(
      `Service ${i}`,
      `<p>Service number ${i} takes ${20 + i} minutes and costs $${40 + i}. Book online or call us.</p>`,
    );
    links.push(`<a href="/service-${i}">Service ${i}</a>`);
  }
  site["/"] = html(
    "Harbor Salon",
    `<p>Welcome to Harbor Salon on the waterfront.</p>${links.join(" ")}`,
  );
  return site; // no robots.txt or sitemap: both 404, which means "crawl by following links"
}

function deps(site: Record<string, FixtureResponse>, embedder = fakeEmbeddingProvider()) {
  const { fetch, calls } = fixtureFetch(ORIGIN, site);
  const value: IngestionDeps = {
    crawl: { fetch, sleep: async () => {}, limits: CRAWL_LIMITS },
    embedder: () => embedder.provider,
    now: () => 0,
  };
  return { deps: value, fetchCalls: calls, embedCalls: embedder.calls };
}

/** Runs steps until no job has work left; returns how many steps it took. */
async function drain(d: IngestionDeps, businessId?: string): Promise<number> {
  for (let steps = 1; steps < 200; steps++) {
    const result = await runIngestionStep({ businessId }, d);
    if (!result) return steps - 1;
  }
  throw new Error("ingestion never finished");
}

async function setup() {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  for (const id of ["alice", "bob"]) {
    await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  }
  const base = {
    type: "salon" as const,
    timezone: "America/New_York",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: [],
  };
  const alice = await createBusiness("alice", { ...base, name: "Harbor Salon" });
  const bob = await createBusiness("bob", { ...base, name: "Bob's Barbers" });
  const site = await addSource("alice", alice.id, { type: "url", url: `${ORIGIN}/` });
  if (!site.ok) throw new Error("setup failed");
  return { alice, bob, source: site.source };
}

async function latestJob(sourceId: string) {
  const [job] = await db
    .select()
    .from(ingestionJobs)
    .where(eq(ingestionJobs.sourceId, sourceId))
    .orderBy(sql`${ingestionJobs.createdAt} desc`)
    .limit(1);
  return job!;
}

async function sourceRow(sourceId: string) {
  const [row] = await db.select().from(sources).where(eq(sources.id, sourceId));
  return row!;
}

describe("ingestion jobs", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("ingests a 30-page site in small steps: queued → crawling → embedding → done", async () => {
    const site = makeSite(30);
    const { deps: d, embedCalls } = deps(site);
    await queueIngestion(ctx.alice.id, ctx.source.id);
    expect((await sourceRow(ctx.source.id)).status).toBe("processing");

    const seen: string[] = [];
    for (
      let result = await runIngestionStep({}, d);
      result;
      result = await runIngestionStep({}, d)
    ) {
      if (seen.at(-1) !== result.status) seen.push(result.status);
    }
    expect(seen).toEqual(["crawling", "embedding", "done"]);

    const job = await latestJob(ctx.source.id);
    expect(job).toMatchObject({
      status: "done",
      pagesFound: 30,
      pagesEmbedded: 30,
      pagesUnchanged: 0,
      crawlState: null,
      lockedUntil: null,
    });
    expect(job.finishedAt).not.toBeNull();
    expect(job.chunksWritten).toBe(await countChunks(ctx.alice.id));
    expect(job.chunksWritten).toBeGreaterThanOrEqual(30);
    // 30 pages at 10 per step → 3 embedding calls, never one huge one.
    expect(embedCalls).toHaveLength(3);

    expect(await sourceRow(ctx.source.id)).toMatchObject({ status: "ready", error: null });
    const [row] = await db
      .select()
      .from(chunks)
      .where(eq(chunks.sourceUrl, `${ORIGIN}/service-7`));
    expect(row).toMatchObject({ embeddingModel: "fake-embedding", title: "Service 7" });
  });

  it("splits the crawl across steps of at most a few pages", async () => {
    const { deps: d, fetchCalls } = deps(makeSite(30));
    await queueIngestion(ctx.alice.id, ctx.source.id);

    await runIngestionStep({}, d); // queued → crawling: robots.txt + sitemap only
    expect(fetchCalls.filter((url) => !url.includes("robots") && !url.includes("sitemap"))).toEqual(
      [],
    );

    await runIngestionStep({}, d); // first crawling step
    const job = await latestJob(ctx.source.id);
    expect(job.status).toBe("crawling");
    expect(job.pagesFound).toBe(STEP_LIMITS.crawlPagesPerStep);
    expect(job.crawlState?.queue.length).toBeGreaterThan(0); // saved for the next step
  });

  it("re-running skips unchanged pages and creates no duplicate chunks", async () => {
    const site = makeSite(30);
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(deps(site).deps);
    const before = await countChunks(ctx.alice.id);

    const second = deps(site);
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(second.deps);

    expect(await countChunks(ctx.alice.id)).toBe(before);
    expect(second.embedCalls).toHaveLength(0); // nothing changed → nothing paid for
    expect(await latestJob(ctx.source.id)).toMatchObject({
      status: "done",
      pagesFound: 30,
      pagesUnchanged: 30,
      pagesEmbedded: 0,
    });
  });

  it("re-embeds unchanged pages when the embedding model changed", async () => {
    const site = makeSite(5);
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(deps(site).deps);

    // Same content, new model: the old vectors can't be compared with new questions.
    const second = deps(site, fakeEmbeddingProvider({ model: "fake-embedding-v2" }));
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(second.deps);

    expect(second.embedCalls.length).toBeGreaterThan(0);
    expect(await latestJob(ctx.source.id)).toMatchObject({
      status: "done",
      pagesFound: 5,
      pagesUnchanged: 0,
      pagesEmbedded: 5,
    });
    const models = await db
      .selectDistinct({ model: chunks.embeddingModel })
      .from(chunks)
      .where(eq(chunks.businessId, ctx.alice.id));
    expect(models).toEqual([{ model: "fake-embedding-v2" }]);

    // And a third run with that model is back to "nothing to do".
    const third = deps(site, fakeEmbeddingProvider({ model: "fake-embedding-v2" }));
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(third.deps);
    expect(third.embedCalls).toHaveLength(0);
  });

  it("re-embeds only changed pages and drops pages that disappeared", async () => {
    const site = makeSite(30);
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(deps(site).deps);

    const changed = { ...site };
    changed["/service-3"] = {
      ...site["/service-3"]!,
      body: site["/service-3"]!.body.replace("costs $43", "costs $99"),
    };
    delete changed["/service-5"];
    changed["/"] = {
      ...site["/"]!,
      body: site["/"]!.body.replace('<a href="/service-5">Service 5</a>', ""),
    };

    const second = deps(changed);
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(second.deps);

    const job = await latestJob(ctx.source.id);
    // The home page changed too (one link fewer), so 2 pages were re-embedded.
    expect(job).toMatchObject({
      pagesFound: 29,
      pagesEmbedded: 2,
      pagesRemoved: 1,
      pagesUnchanged: 27,
    });
    expect(second.embedCalls.flat().some((text) => text.includes("$99"))).toBe(true);

    const urls = await db
      .select({ url: sourcePages.url })
      .from(sourcePages)
      .orderBy(asc(sourcePages.url));
    expect(urls.map((u) => u.url)).not.toContain(`${ORIGIN}/service-5`);
    const gone = await db
      .select()
      .from(chunks)
      .where(eq(chunks.sourceUrl, `${ORIGIN}/service-5`));
    expect(gone).toEqual([]);
  });

  it("ingests a pasted FAQ without crawling", async () => {
    const faq = await addSource("alice", ctx.alice.id, {
      type: "faq",
      title: "FAQ",
      content: "Q: Do you take walk-ins? A: Yes, weekdays until 4pm.",
    });
    if (!faq.ok) throw new Error("setup failed");
    const { deps: d, fetchCalls } = deps(makeSite());
    await queueIngestion(ctx.alice.id, faq.source.id);
    await drain(d);

    expect(fetchCalls).toEqual([]);
    expect(await latestJob(faq.source.id)).toMatchObject({ status: "done", pagesEmbedded: 1 });
    const rows = await db.select().from(chunks).where(eq(chunks.sourceId, faq.source.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sourceUrl: null, title: "FAQ" });
  });

  it("fails without wiping the index when the site has no readable pages", async () => {
    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(deps(makeSite(5)).deps);
    const before = await countChunks(ctx.alice.id);

    await queueIngestion(ctx.alice.id, ctx.source.id);
    await drain(deps({}).deps); // the site now answers 404 everywhere

    const job = await latestJob(ctx.source.id);
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/No readable pages found/);
    expect(await countChunks(ctx.alice.id)).toBe(before);
    expect(await sourceRow(ctx.source.id)).toMatchObject({ status: "failed" });
  });

  it("retries a failing step, then marks the job failed with the error", async () => {
    const broken = fakeEmbeddingProvider({ failWith: "Embeddings API is down" });
    const { deps: d } = deps(makeSite(3), broken);
    await queueIngestion(ctx.alice.id, ctx.source.id);

    // Steps succeed until the first embedding step, which fails...
    let result = await runIngestionStep({}, d);
    while (result && result.error === null) result = await runIngestionStep({}, d);
    expect(result).toMatchObject({ status: "embedding", error: "Embeddings API is down" });

    // ...and the job then rests (lease pushed into the future) instead of retrying at once.
    expect(await runIngestionStep({}, d)).toBeNull();

    // Let the retry delays pass, twice more → given up.
    for (let attempt = 2; attempt <= STEP_LIMITS.maxAttempts; attempt++) {
      await db.update(ingestionJobs).set({ lockedUntil: null });
      result = await runIngestionStep({}, d);
    }
    expect(result).toMatchObject({ status: "failed", error: "Embeddings API is down" });
    expect(broken.calls).toHaveLength(STEP_LIMITS.maxAttempts);
    expect(await sourceRow(ctx.source.id)).toMatchObject({
      status: "failed",
      error: "Embeddings API is down",
    });
  });

  it("allows only one unfinished job per source", async () => {
    const first = await queueIngestion(ctx.alice.id, ctx.source.id);
    const second = await queueIngestion(ctx.alice.id, ctx.source.id);
    expect(second.id).toBe(first.id);
    expect(await db.select().from(ingestionJobs)).toHaveLength(1);
  });

  it("never hands the same job to two steps at once (lease + SKIP LOCKED)", async () => {
    await queueIngestion(ctx.alice.id, ctx.source.id);
    const [a, b] = await Promise.all([
      claimNextJob({ leaseMs: 60_000 }),
      claimNextJob({ leaseMs: 60_000 }),
    ]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    // Still leased: a later step finds nothing to do.
    expect(await claimNextJob({ leaseMs: 60_000 })).toBeNull();
  });

  it("only runs the given business's jobs, and owners can only queue their own sources", async () => {
    expect(await queueIngestionForOwner("bob", ctx.alice.id, ctx.source.id)).toBeNull();
    expect(await queueIngestionForOwner("bob", ctx.bob.id, ctx.source.id)).toBeNull();

    await queueIngestionForOwner("alice", ctx.alice.id, ctx.source.id);
    const { deps: d } = deps(makeSite(3));
    expect(await runIngestionStep({ businessId: ctx.bob.id }, d)).toBeNull();
    expect(await runIngestionStep({ businessId: ctx.alice.id }, d)).not.toBeNull();
  });
});

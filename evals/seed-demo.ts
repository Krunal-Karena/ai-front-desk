/**
 * Seeds the fictional demo business and ingests its website through the real pipeline
 * (crawl → extract → chunk → embed → pgvector), with pages served from fixtures/demo-site.
 *
 *   pnpm seed:demo                        # placeholder owner (can't sign in)
 *   pnpm seed:demo --owner you@example.com  # attach to your account, see it in the dashboard
 *   pnpm seed:demo --fake                 # offline embeddings, no API key
 *
 * Safe to re-run: it reuses the business and source, and ingestion only re-embeds pages
 * whose content or embedding model changed.
 */
import { and, desc, eq } from "drizzle-orm";
import { countChunks } from "@/lib/db/chunks";
import { db } from "@/lib/db/client";
import { queueIngestion } from "@/lib/db/ingestion";
import { businesses, ingestionJobs, sources, user } from "@/lib/db/schema";
import { addSource } from "@/lib/db/sources";
import { createBusiness } from "@/lib/db/tenant";
import { CRAWL_LIMITS } from "@/lib/ingestion/crawl";
import { runIngestionStep, type IngestionDeps } from "@/lib/ingestion/job";
import { DEMO_BUSINESS, DEMO_START_URL, demoSiteFetch } from "./lib/demo-site";
import { argValue, hasFlag } from "./lib/cli";
import { pickEmbedder } from "./lib/embedder";

const PLACEHOLDER_OWNER = {
  id: "demo-owner",
  name: "Demo owner",
  email: "demo-owner@brightsmile-dental.example",
};

async function main() {
  const embedder = pickEmbedder(hasFlag("--fake"));
  const ownerId = await resolveOwner(argValue("--owner"));

  const [existing] = await db
    .select()
    .from(businesses)
    .where(and(eq(businesses.ownerId, ownerId), eq(businesses.name, DEMO_BUSINESS.name)))
    .limit(1);
  const business = existing ?? (await createBusiness(ownerId, DEMO_BUSINESS));
  console.log(`${existing ? "Using" : "Created"} business ${business.name} (${business.id})`);

  const sourceId = await ensureSource(ownerId, business.id);
  await queueIngestion(business.id, sourceId);

  const deps: IngestionDeps = {
    crawl: { fetch: demoSiteFetch(), sleep: async () => {}, limits: CRAWL_LIMITS },
    embedder: () => embedder,
    now: () => Date.now(),
  };
  let steps = 0;
  for (;;) {
    const step = await runIngestionStep({ businessId: business.id }, deps);
    if (!step) break;
    steps++;
    console.log(`  step ${steps}: ${step.status}${step.error ? ` (${step.error})` : ""}`);
    if (steps > 100) throw new Error("Ingestion didn't finish in 100 steps");
  }

  const [job] = await db
    .select()
    .from(ingestionJobs)
    .where(eq(ingestionJobs.sourceId, sourceId))
    .orderBy(desc(ingestionJobs.createdAt))
    .limit(1);
  if (job?.status !== "done") {
    // e.g. a failed embedding call waiting for its retry: the job resumes on the next run.
    console.error(
      `Ingestion is ${job?.status ?? "missing"}: ${job?.error ?? ""}. Re-run to resume.`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `Done: ${job.pagesFound} pages (${job.pagesEmbedded} embedded, ${job.pagesUnchanged} unchanged, ` +
      `${job.pagesRemoved} removed), ${await countChunks(business.id)} chunks, model ${embedder.model}`,
  );
  console.log(`Inspect it: /dashboard/businesses/${business.id}/inspect`);
}

/** The user with this email, or a placeholder owner that has no password. */
async function resolveOwner(email: string | undefined): Promise<string> {
  if (email) {
    const [found] = await db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, email))
      .limit(1);
    if (!found) throw new Error(`No user with email ${email}. Sign up in the app first.`);
    return found.id;
  }
  await db.insert(user).values(PLACEHOLDER_OWNER).onConflictDoNothing();
  return PLACEHOLDER_OWNER.id;
}

async function ensureSource(ownerId: string, businessId: string): Promise<string> {
  const added = await addSource(ownerId, businessId, { type: "url", url: DEMO_START_URL });
  if (added.ok) return added.source.id;
  const [source] = await db
    .select({ id: sources.id })
    .from(sources)
    .where(and(eq(sources.businessId, businessId), eq(sources.url, DEMO_START_URL)))
    .limit(1);
  if (!source) throw new Error(`Couldn't add the demo website: ${added.error}`);
  return source.id;
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());

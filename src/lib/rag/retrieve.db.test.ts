import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { indexStats, savePageChunks, type EmbeddedChunk } from "@/lib/db/chunks";
import { db } from "@/lib/db/client";
import { llmCalls, user } from "@/lib/db/schema";
import { addSource } from "@/lib/db/sources";
import { createBusiness } from "@/lib/db/tenant";
import { fakeEmbeddingProvider, fakeVector } from "../../../test/fixtures/fake-embeddings";
import { RETRIEVAL } from "./config";
import { retrieve } from "./retrieve";

const SITE = "https://maple.example";

/** Chunks of one page, embedded with the fake (hashed bag of words) model. */
function page(url: string, texts: string[]): EmbeddedChunk[] {
  return texts.map((text, index) => ({
    index,
    sourceUrl: url,
    title: "Maple Street Dental",
    headingPath: [url.split("/").pop() ?? ""],
    text,
    tokenCount: 10,
    embedding: fakeVector(text),
  }));
}

async function setup() {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  for (const id of ["alice", "bob"]) {
    await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  }
  const base = {
    type: "clinic" as const,
    timezone: "America/Chicago",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: [],
  };
  const alice = await createBusiness("alice", { ...base, name: "Maple Street Dental" });
  const bob = await createBusiness("bob", { ...base, name: "Bob's Clinic" });
  const aliceSite = await addSource("alice", alice.id, { type: "url", url: `${SITE}/` });
  const bobSite = await addSource("bob", bob.id, { type: "url", url: "https://bob.example/" });
  if (!aliceSite.ok || !bobSite.ok) throw new Error("setup failed");

  const save = (
    businessId: string,
    sourceId: string,
    chunks: EmbeddedChunk[],
    model = "fake-embedding",
  ) =>
    savePageChunks({
      businessId,
      sourceId,
      sourceUrl: chunks[0]!.sourceUrl,
      embeddingModel: model,
      chunks,
    });

  await save(
    alice.id,
    aliceSite.source.id,
    page(`${SITE}/prices`, [
      "Teeth cleaning costs 120 dollars for adults",
      "Whitening costs 300 dollars per session",
    ]),
  );
  await save(
    alice.id,
    aliceSite.source.id,
    page(`${SITE}/hours`, ["We are open Monday to Friday from 8am to 5pm"]),
  );
  return { alice, bob, aliceSourceId: aliceSite.source.id, bobSourceId: bobSite.source.id, save };
}

describe("retrieve", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  beforeEach(async () => {
    ctx = await setup();
  });

  it("returns the closest chunks first, with similarity scores", async () => {
    const { provider, calls } = fakeEmbeddingProvider();
    const result = await retrieve(
      { businessId: ctx.alice.id, query: "How much does teeth cleaning cost?", minScore: 0 },
      { embedder: () => provider },
    );

    expect(calls).toEqual([["How much does teeth cleaning cost?"]]); // one call, just the query
    expect(result.chunks[0]?.content).toBe("Teeth cleaning costs 120 dollars for adults");
    expect(result.chunks[0]?.sourceUrl).toBe(`${SITE}/prices`);
    const scores = result.chunks.map((c) => c.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    expect(scores[0]).toBeGreaterThan(0.3);
    expect(scores[0]).toBeLessThanOrEqual(1);
  });

  it("logs the question's embedding call against the business", async () => {
    const { provider } = fakeEmbeddingProvider();
    await retrieve({ businessId: ctx.alice.id, query: "hours" }, { embedder: () => provider });

    const rows = await db.select().from(llmCalls).where(eq(llmCalls.businessId, ctx.alice.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "embedding", model: "fake-embedding", error: null });
  });

  it("returns at most k chunks", async () => {
    const { provider } = fakeEmbeddingProvider();
    const result = await retrieve(
      { businessId: ctx.alice.id, query: "cost", k: 1, minScore: 0 },
      { embedder: () => provider },
    );
    expect(result.chunks.length + result.belowThreshold.length).toBe(1);
  });

  it("treats an unrelated question as no good match", async () => {
    const { provider } = fakeEmbeddingProvider();
    const result = await retrieve(
      { businessId: ctx.alice.id, query: "Do you sell parrot food?" },
      { embedder: () => provider },
    );
    expect(result.chunks).toEqual([]);
    expect(result.belowThreshold.length).toBeGreaterThan(0);
    for (const chunk of result.belowThreshold) expect(chunk.score).toBeLessThan(RETRIEVAL.minScore);
  });

  it("never returns another business's chunks, even a perfect match", async () => {
    const question = "Teeth cleaning costs 120 dollars for adults";
    await ctx.save(ctx.bob.id, ctx.bobSourceId, [
      { ...page("https://bob.example/prices", [question])[0]! },
    ]);
    const { provider } = fakeEmbeddingProvider();

    const forAlice = await retrieve(
      { businessId: ctx.alice.id, query: question, k: RETRIEVAL.maxK, minScore: 0 },
      { embedder: () => provider },
    );
    const forBob = await retrieve(
      { businessId: ctx.bob.id, query: question, k: RETRIEVAL.maxK, minScore: 0 },
      { embedder: () => provider },
    );

    expect(forAlice.chunks.map((c) => c.sourceId)).not.toContain(ctx.bobSourceId);
    expect(forAlice.chunks).toHaveLength(3);
    expect(forBob.chunks.map((c) => c.sourceUrl)).toEqual(["https://bob.example/prices"]);
  });

  it("ignores chunks embedded with a different model", async () => {
    await ctx.save(
      ctx.alice.id,
      ctx.aliceSourceId,
      page(`${SITE}/old`, ["Teeth cleaning costs 120 dollars for adults"]),
      "old-model",
    );
    const { provider } = fakeEmbeddingProvider();
    const result = await retrieve(
      { businessId: ctx.alice.id, query: "teeth cleaning", k: RETRIEVAL.maxK, minScore: 0 },
      { embedder: () => provider },
    );
    expect(result.chunks.map((c) => c.sourceUrl)).not.toContain(`${SITE}/old`);

    const stats = await indexStats(ctx.alice.id);
    expect(stats).toEqual({
      byModel: [
        { model: "fake-embedding", chunks: 3 },
        { model: "old-model", chunks: 1 },
      ],
      total: 4,
    });
  });

  it("rejects bad input before paying for an embedding", async () => {
    const { provider, calls } = fakeEmbeddingProvider();
    const deps = { embedder: () => provider };
    const businessId = ctx.alice.id;

    await expect(retrieve({ businessId, query: "   " }, deps)).rejects.toThrow("empty");
    await expect(
      retrieve({ businessId, query: "x".repeat(RETRIEVAL.maxQueryChars + 1) }, deps),
    ).rejects.toThrow("longer than");
    await expect(retrieve({ businessId, query: "hours", k: 0 }, deps)).rejects.toThrow("k must");
    await expect(
      retrieve({ businessId, query: "hours", k: RETRIEVAL.maxK + 1 }, deps),
    ).rejects.toThrow("k must");
    expect(calls).toEqual([]);
  });

  it("returns nothing for a business with an empty index", async () => {
    const { provider } = fakeEmbeddingProvider();
    const result = await retrieve(
      { businessId: ctx.bob.id, query: "hours", minScore: 0 },
      { embedder: () => provider },
    );
    expect(result).toMatchObject({ chunks: [], belowThreshold: [] });
  });
});

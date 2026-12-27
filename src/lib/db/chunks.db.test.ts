import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "@/lib/embeddings/models";
import { countChunks, savePageChunks, type EmbeddedChunk } from "./chunks";
import { db } from "./client";
import { chunks, sources, user } from "./schema";
import { addSource, deleteSource } from "./sources";
import { createBusiness } from "./tenant";

/** A unit vector pointing along one axis, optionally tilted toward a second axis. */
function vec(axis: number, tiltAxis?: number, tilt = 0): number[] {
  const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  v[axis] = 1;
  if (tiltAxis !== undefined) v[tiltAxis] = tilt;
  const norm = Math.hypot(...v);
  return v.map((x) => x / norm);
}

function chunk(index: number, sourceUrl: string | null, embedding: number[]): EmbeddedChunk {
  return {
    index,
    sourceUrl,
    title: "Maple Street Dental",
    headingPath: ["Services", `Part ${index}`],
    text: `Chunk ${index} of ${sourceUrl ?? "faq"}`,
    tokenCount: 6,
    embedding,
  };
}

const PRICES = "https://maple.example/prices";
const HOURS = "https://maple.example/hours";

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
  const bob = await createBusiness("bob", { ...base, name: "Bob's Salon" });
  const site = await addSource("alice", alice.id, { type: "url", url: "https://maple.example/" });
  const faq = await addSource("alice", alice.id, {
    type: "faq",
    title: "FAQ",
    content: "Q: Walk-ins? A: Yes, until 4pm.",
  });
  if (!site.ok || !faq.ok) throw new Error("setup failed");
  return { alice, bob, siteId: site.source.id, faqId: faq.source.id };
}

function save(
  businessId: string,
  sourceId: string,
  sourceUrl: string | null,
  items: EmbeddedChunk[],
) {
  return savePageChunks({
    businessId,
    sourceId,
    sourceUrl,
    embeddingModel: EMBEDDING_MODEL,
    chunks: items,
  });
}

describe("chunk storage (pgvector)", () => {
  let ctx: Awaited<ReturnType<typeof setup>>;

  beforeEach(async () => {
    ctx = await setup();
  });

  it("stores chunks with their vector, model and heading path", async () => {
    const result = await save(ctx.alice.id, ctx.siteId, PRICES, [
      chunk(0, PRICES, vec(0)),
      chunk(1, PRICES, vec(1)),
    ]);
    expect(result).toEqual({ ok: true, saved: 2 });

    const rows = await db.select().from(chunks).orderBy(asc(chunks.chunkIndex));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      businessId: ctx.alice.id,
      sourceId: ctx.siteId,
      sourceUrl: PRICES,
      chunkIndex: 0,
      headingPath: ["Services", "Part 0"],
      embeddingModel: EMBEDDING_MODEL,
      tokenCount: 6,
    });
    // The vector round-trips through Postgres intact.
    expect(rows[0]!.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(rows[0]!.embedding[0]).toBe(1);
  });

  it("re-saving a page replaces its chunks and leaves other pages alone", async () => {
    await save(
      ctx.alice.id,
      ctx.siteId,
      PRICES,
      [0, 1, 2].map((i) => chunk(i, PRICES, vec(i))),
    );
    await save(ctx.alice.id, ctx.siteId, HOURS, [chunk(0, HOURS, vec(5))]);

    // The prices page changed and now has only one chunk.
    await save(ctx.alice.id, ctx.siteId, PRICES, [chunk(0, PRICES, vec(9))]);

    const rows = await db
      .select({ url: chunks.sourceUrl, index: chunks.chunkIndex })
      .from(chunks)
      .orderBy(asc(chunks.sourceUrl), asc(chunks.chunkIndex));
    expect(rows).toEqual([
      { url: HOURS, index: 0 },
      { url: PRICES, index: 0 },
    ]);
  });

  it("replaces chunks of a faq/file source, which have no page URL", async () => {
    await save(ctx.alice.id, ctx.faqId, null, [chunk(0, null, vec(0)), chunk(1, null, vec(1))]);
    await save(ctx.alice.id, ctx.faqId, null, [chunk(0, null, vec(2))]);
    expect(await countChunks(ctx.alice.id)).toBe(1);
  });

  it("refuses duplicate positions, including when the URL is null", async () => {
    // NULLS NOT DISTINCT: two "chunk 0 of the FAQ" rows count as a collision.
    const dup = [chunk(0, null, vec(0)), chunk(0, null, vec(1))];
    await expect(save(ctx.alice.id, ctx.faqId, null, dup)).rejects.toThrow();
  });

  it("won't save chunks for a source of another business", async () => {
    const result = await save(ctx.bob.id, ctx.siteId, PRICES, [chunk(0, PRICES, vec(0))]);
    expect(result).toEqual({ ok: false, error: "not_found" });
    expect(await countChunks(ctx.bob.id)).toBe(0);
    expect(await countChunks(ctx.alice.id)).toBe(0);
  });

  it("rejects chunks that belong to a different page than the one being saved", async () => {
    await expect(save(ctx.alice.id, ctx.siteId, PRICES, [chunk(0, HOURS, vec(0))])).rejects.toThrow(
      /is from https:\/\/maple.example\/hours/,
    );
  });

  it("keeps the old chunks if the new set fails to save (transaction)", async () => {
    await save(ctx.alice.id, ctx.siteId, PRICES, [chunk(0, PRICES, vec(0))]);

    // A vector of the wrong length: the vector(1536) column rejects it mid-transaction.
    const bad = { ...chunk(0, PRICES, vec(0)), embedding: [0.1, 0.2, 0.3] };
    await expect(save(ctx.alice.id, ctx.siteId, PRICES, [bad])).rejects.toThrow();

    const rows = await db.select({ text: chunks.content }).from(chunks);
    expect(rows).toEqual([{ text: `Chunk 0 of ${PRICES}` }]);
  });

  it("deletes a source's chunks when the source is deleted (cascade)", async () => {
    await save(ctx.alice.id, ctx.siteId, PRICES, [chunk(0, PRICES, vec(0))]);
    await save(ctx.alice.id, ctx.faqId, null, [chunk(0, null, vec(1))]);

    await deleteSource("alice", ctx.alice.id, ctx.siteId);

    const left = await db.select({ sourceId: chunks.sourceId }).from(chunks);
    expect(left).toEqual([{ sourceId: ctx.faqId }]);
    expect(await db.select().from(sources).where(eq(sources.id, ctx.siteId))).toEqual([]);
  });

  it("orders chunks by cosine distance (<=>) to a query vector", async () => {
    await save(ctx.alice.id, ctx.siteId, PRICES, [
      chunk(0, PRICES, vec(0)), // far from the query
      chunk(1, PRICES, vec(1, 2, 0.2)), // very close
      chunk(2, PRICES, vec(1, 2, 1)), // in between
    ]);
    const query = JSON.stringify(vec(1));

    const rows = await db.execute<{ chunk_index: number; distance: number }>(sql`
      select chunk_index, embedding <=> ${query}::vector as distance
      from chunks
      where business_id = ${ctx.alice.id}
      order by distance
      limit 3
    `);
    expect(rows.map((r) => r.chunk_index)).toEqual([1, 2, 0]);
    expect(Number(rows[0]!.distance)).toBeLessThan(0.05);
    expect(Number(rows[2]!.distance)).toBeCloseTo(1); // perpendicular: similarity 0
  });

  it("can answer nearest-neighbour queries from the HNSW index", async () => {
    await save(ctx.alice.id, ctx.siteId, PRICES, [chunk(0, PRICES, vec(0))]);
    const query = JSON.stringify(vec(1));

    // With a handful of rows Postgres would rightly prefer a plain scan, so turn that off
    // to see that the index is usable for this query shape.
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      return tx.execute<{ "QUERY PLAN": string }>(sql`
        explain select id from chunks order by embedding <=> ${query}::vector limit 5
      `);
    });
    expect(plan.map((row) => row["QUERY PLAN"]).join("\n")).toContain("chunks_embedding_hnsw_idx");
  });
});

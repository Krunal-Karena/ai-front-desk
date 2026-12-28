import "server-only";
import { and, asc, cosineDistance, count, desc, eq, isNull, sql } from "drizzle-orm";
import type { Chunk } from "@/lib/ingestion/chunk";
import { db } from "./client";
import { chunks, sources } from "./schema";

/**
 * Storage for embedded chunks. Called by ingestion (server-side jobs, not a signed-in
 * user), so queries are scoped by business ID, and the source must belong to it.
 */

export type EmbeddedChunk = Chunk & { embedding: number[] };

export type SavePageChunksInput = {
  businessId: string;
  sourceId: string;
  /** The page these chunks came from; null for faq/file sources. */
  sourceUrl: string | null;
  embeddingModel: string;
  chunks: EmbeddedChunk[];
};

export type SavePageChunksResult = { ok: true; saved: number } | { ok: false; error: "not_found" };

/**
 * Replaces all chunks of one page (or one faq/file source) with `input.chunks`.
 *
 * Delete + insert in one transaction: a re-crawled page may now have fewer chunks, and
 * retrieval running at the same moment sees either the old set or the new set, never a
 * half-written mix. If anything fails, the old chunks stay.
 */
export async function savePageChunks(input: SavePageChunksInput): Promise<SavePageChunksResult> {
  for (const chunk of input.chunks) {
    if (chunk.sourceUrl !== input.sourceUrl) {
      throw new Error(`Chunk ${chunk.index} is from ${chunk.sourceUrl}, not ${input.sourceUrl}`);
    }
  }

  return db.transaction(async (tx) => {
    const [source] = await tx
      .select({ id: sources.id })
      .from(sources)
      .where(and(eq(sources.id, input.sourceId), eq(sources.businessId, input.businessId)))
      .limit(1);
    if (!source) return { ok: false as const, error: "not_found" as const };

    await tx
      .delete(chunks)
      .where(
        and(
          eq(chunks.businessId, input.businessId),
          eq(chunks.sourceId, input.sourceId),
          input.sourceUrl === null
            ? isNull(chunks.sourceUrl)
            : eq(chunks.sourceUrl, input.sourceUrl),
        ),
      );

    if (input.chunks.length > 0) {
      await tx.insert(chunks).values(
        input.chunks.map((chunk) => ({
          businessId: input.businessId,
          sourceId: input.sourceId,
          sourceUrl: input.sourceUrl,
          chunkIndex: chunk.index,
          title: chunk.title,
          headingPath: chunk.headingPath,
          content: chunk.text,
          tokenCount: chunk.tokenCount,
          embedding: chunk.embedding,
          embeddingModel: input.embeddingModel,
        })),
      );
    }
    return { ok: true as const, saved: input.chunks.length };
  });
}

export type SearchChunksInput = {
  businessId: string;
  /** Only chunks embedded with this model: vectors from different models aren't comparable. */
  embeddingModel: string;
  /** The question's vector, from the same model. */
  vector: number[];
  limit: number;
};

export type ChunkMatch = {
  id: string;
  sourceId: string;
  sourceUrl: string | null;
  title: string;
  headingPath: string[];
  content: string;
  tokenCount: number;
  /** Cosine distance: 0 = same direction, 1 = unrelated, 2 = opposite. Smaller is closer. */
  distance: number;
};

/**
 * The `limit` chunks of one business closest to `vector`, nearest first.
 *
 * `ORDER BY embedding <=> $vector LIMIT n` is what lets Postgres use the HNSW index.
 * HNSW is approximate: it walks a graph and collects about `hnsw.ef_search` (default 40)
 * candidates, and the WHERE filter runs on those candidates afterwards. With many
 * businesses in one table, all 40 could belong to other tenants and we'd get back too
 * few rows (or none). `iterative_scan = strict_order` makes pgvector keep walking until
 * `limit` rows pass the filter, still in exact distance order. `SET LOCAL` lasts only
 * for this transaction, so it never leaks to other queries on the pooled connection.
 * (pgvector 1.0 already defaults to strict_order; older versions, which hosted
 * Postgres may run, default to off, so we set it ourselves.)
 */
export async function searchChunks(input: SearchChunksInput): Promise<ChunkMatch[]> {
  const distance = cosineDistance(chunks.embedding, input.vector);

  return db.transaction(async (tx) => {
    await tx.execute(sql`set local hnsw.iterative_scan = strict_order`);
    const rows = await tx
      .select({
        id: chunks.id,
        sourceId: chunks.sourceId,
        sourceUrl: chunks.sourceUrl,
        title: chunks.title,
        headingPath: chunks.headingPath,
        content: chunks.content,
        tokenCount: chunks.tokenCount,
        distance: sql<number>`${distance}`.mapWith(Number),
      })
      .from(chunks)
      .where(
        and(
          eq(chunks.businessId, input.businessId),
          eq(chunks.embeddingModel, input.embeddingModel),
        ),
      )
      // Tie-break on id so equal distances come back in a stable order.
      .orderBy(distance, asc(chunks.id))
      .limit(input.limit);
    return rows;
  });
}

export type IndexStats = {
  /** Chunks per embedding model, most first. More than one entry means some need re-ingesting. */
  byModel: { model: string; chunks: number }[];
  total: number;
};

/** What a business's index holds, for the inspect page. */
export async function indexStats(businessId: string): Promise<IndexStats> {
  const n = count();
  const byModel = await db
    .select({ model: chunks.embeddingModel, chunks: n })
    .from(chunks)
    .where(eq(chunks.businessId, businessId))
    .groupBy(chunks.embeddingModel)
    .orderBy(desc(n));
  return { byModel, total: byModel.reduce((sum, row) => sum + row.chunks, 0) };
}

/** How many chunks a business has (dashboard stats, tests). */
export async function countChunks(businessId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(chunks)
    .where(eq(chunks.businessId, businessId));
  return row?.n ?? 0;
}

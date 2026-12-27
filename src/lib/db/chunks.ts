import "server-only";
import { and, count, eq, isNull } from "drizzle-orm";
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

/** How many chunks a business has (dashboard stats, tests). */
export async function countChunks(businessId: string): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(chunks)
    .where(eq(chunks.businessId, businessId));
  return row?.n ?? 0;
}

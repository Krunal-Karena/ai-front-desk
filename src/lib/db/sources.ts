import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./client";
import { businesses, sources, type Source } from "./schema";
import { getOwnedBusiness } from "./tenant";

/**
 * Tenant-scoped access to a business's knowledge sources.
 * A source belongs to a business, which belongs to a user: every query checks the
 * whole chain in SQL, so you can only see or delete sources of businesses you own.
 */

/** Already-validated input (see src/lib/sources/input.ts and extract.ts). */
export type NewSource =
  | { type: "url"; url: string }
  | { type: "faq"; title: string; content: string }
  | { type: "file"; fileName: string; byteSize: number; content: string };

export type AddSourceResult =
  { ok: true; source: Source } | { ok: false; error: "not_found" | "duplicate" };

const uuid = z.uuid();

/** Subquery: IDs of the businesses this user owns. */
function ownedBusinessIds(userId: string) {
  return db.select({ id: businesses.id }).from(businesses).where(eq(businesses.ownerId, userId));
}

/** Newest first. Leaves out `content` (can be large); returns its length instead. */
export async function listSources(userId: string, businessId: string) {
  if (!uuid.safeParse(businessId).success) return [];

  return db
    .select({
      id: sources.id,
      type: sources.type,
      status: sources.status,
      title: sources.title,
      url: sources.url,
      fileName: sources.fileName,
      byteSize: sources.byteSize,
      error: sources.error,
      createdAt: sources.createdAt,
      contentChars: sql<number | null>`char_length(${sources.content})`,
    })
    .from(sources)
    .where(
      and(
        eq(sources.businessId, businessId),
        inArray(sources.businessId, ownedBusinessIds(userId)),
      ),
    )
    .orderBy(desc(sources.createdAt));
}

export async function addSource(
  userId: string,
  businessId: string,
  input: NewSource,
): Promise<AddSourceResult> {
  const business = await getOwnedBusiness(userId, businessId);
  if (!business) return { ok: false, error: "not_found" };

  try {
    const [source] = await db
      .insert(sources)
      .values({ businessId: business.id, ...toColumns(input) })
      .returning();
    return { ok: true, source: source! };
  } catch (error) {
    // The unique index (business_id, url) rejects adding the same website twice.
    if (isUniqueViolation(error)) return { ok: false, error: "duplicate" };
    throw error;
  }
}

/** True if a source was deleted; false if it doesn't exist or isn't the user's. */
export async function deleteSource(
  userId: string,
  businessId: string,
  sourceId: string,
): Promise<boolean> {
  if (!uuid.safeParse(businessId).success || !uuid.safeParse(sourceId).success) return false;

  const deleted = await db
    .delete(sources)
    .where(
      and(
        eq(sources.id, sourceId),
        eq(sources.businessId, businessId),
        inArray(sources.businessId, ownedBusinessIds(userId)),
      ),
    )
    .returning({ id: sources.id });
  return deleted.length > 0;
}

function toColumns(input: NewSource) {
  switch (input.type) {
    case "url": {
      const url = new URL(input.url);
      const path = url.pathname === "/" ? "" : url.pathname;
      return { type: "url" as const, url: input.url, title: `${url.hostname}${path}` };
    }
    case "faq":
      return { type: "faq" as const, title: input.title, content: input.content };
    case "file":
      return {
        type: "file" as const,
        title: input.fileName,
        fileName: input.fileName,
        byteSize: input.byteSize,
        content: input.content,
      };
  }
}

/** Postgres error 23505 = unique_violation. Drizzle may wrap the driver error in `cause`. */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    if ("code" in current && current.code === "23505") return true;
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

import "server-only";
import { lt, sql } from "drizzle-orm";
import { db } from "./client";
import { rateLimits } from "./schema";

/**
 * Counts one request against (key, window) and returns the new total.
 *
 * One atomic statement: insert the row with count 1, or if it exists, add 1, and return
 * the result. The obvious alternative, "SELECT count, then UPDATE count + 1", loses hits
 * when two requests arrive together: both read 7, both write 8. Postgres's row lock in
 * ON CONFLICT DO UPDATE makes the second request wait and see the first one's 8.
 */
export async function hitRateLimit(key: string, windowStart: Date): Promise<number> {
  const [row] = await db
    .insert(rateLimits)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: [rateLimits.key, rateLimits.windowStart],
      set: { count: sql`${rateLimits.count} + 1` },
    })
    .returning({ count: rateLimits.count });
  return row!.count;
}

/** Deletes counters for windows that started before `before`. Returns how many. */
export async function pruneRateLimits(before: Date): Promise<number> {
  const deleted = await db
    .delete(rateLimits)
    .where(lt(rateLimits.windowStart, before))
    .returning({ key: rateLimits.key });
  return deleted.length;
}

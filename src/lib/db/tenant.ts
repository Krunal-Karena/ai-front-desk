import "server-only";
import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "./client";
import { businesses, type Business } from "./schema";

/**
 * Tenant-scoped access for the dashboard.
 *
 * Authentication (who is this?) happens in requireUser(). This file is
 * *authorization* (may this user touch this business?). The ownership check is
 * part of the SQL WHERE clause, so a business you don't own is never even loaded.
 * Route handlers and pages must go through these helpers instead of querying
 * `businesses` by ID directly.
 */

const businessIdSchema = z.uuid();

/** The business if `userId` owns it; otherwise null (missing, someone else's, or a malformed ID). */
export async function getOwnedBusiness(
  userId: string,
  businessId: string,
): Promise<Business | null> {
  // IDs come from URLs. A malformed UUID would make Postgres throw, so treat it as "not found".
  if (!businessIdSchema.safeParse(businessId).success) return null;

  const [business] = await db
    .select()
    .from(businesses)
    .where(and(eq(businesses.id, businessId), eq(businesses.ownerId, userId)))
    .limit(1);

  return business ?? null;
}

/**
 * Like getOwnedBusiness, but renders the 404 page when access is denied.
 * 404 rather than 403 is deliberate: "forbidden" would confirm the business exists.
 */
export async function requireOwnedBusiness(userId: string, businessId: string): Promise<Business> {
  const business = await getOwnedBusiness(userId, businessId);
  if (!business) notFound();
  return business;
}

import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { z } from "zod";
import { generatePublicKey } from "@/lib/business/public-key";
import type { BusinessSettingsInput } from "@/lib/business/settings";
import { db } from "./client";
import { businesses, type Business } from "./schema";

/**
 * Tenant-scoped access for the dashboard.
 *
 * Authentication (who is this?) happens in requireUser(). This file is
 * *authorization* (may this user touch this business?). The ownership check is
 * part of the SQL WHERE clause, so a business you don't own is never even loaded
 * or changed. Pages and Server Actions must go through these helpers instead of
 * querying `businesses` by ID directly.
 */

const businessIdSchema = z.uuid();

/** IDs come from URLs and form fields. A malformed UUID would make Postgres throw. */
function isValidBusinessId(businessId: string): boolean {
  return businessIdSchema.safeParse(businessId).success;
}

/** The business if `userId` owns it; otherwise null (missing, someone else's, or a malformed ID). */
export async function getOwnedBusiness(
  userId: string,
  businessId: string,
): Promise<Business | null> {
  if (!isValidBusinessId(businessId)) return null;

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

/** Summary rows for the dashboard list, oldest first. */
export async function listOwnedBusinesses(userId: string) {
  return db
    .select({
      id: businesses.id,
      name: businesses.name,
      type: businesses.type,
      createdAt: businesses.createdAt,
    })
    .from(businesses)
    .where(eq(businesses.ownerId, userId))
    .orderBy(asc(businesses.createdAt));
}

/**
 * Creates a business owned by `userId`. The owner and public key are set here on
 * the server. They are never taken from user input, so they can't be spoofed.
 */
export async function createBusiness(
  userId: string,
  settings: BusinessSettingsInput,
): Promise<Business> {
  const [business] = await db
    .insert(businesses)
    .values({ ...settings, ownerId: userId, publicKey: generatePublicKey() })
    .returning();
  return business!;
}

/**
 * Updates settings only if `userId` owns the business (owner in the WHERE clause).
 * Returns null when nothing matched: not found, not yours, or a malformed ID.
 * `settings` is parsed Zod output, which strips unknown keys, so a crafted form
 * can't sneak in `ownerId` or `publicKey`.
 */
export async function updateOwnedBusiness(
  userId: string,
  businessId: string,
  settings: BusinessSettingsInput,
): Promise<Business | null> {
  if (!isValidBusinessId(businessId)) return null;

  const [business] = await db
    .update(businesses)
    .set(settings)
    .where(and(eq(businesses.id, businessId), eq(businesses.ownerId, userId)))
    .returning();

  return business ?? null;
}

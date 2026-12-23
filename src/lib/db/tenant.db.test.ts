import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { generatePublicKey } from "@/lib/business/public-key";
import { db } from "./client";
import { businesses, user } from "./schema";
import { getOwnedBusiness, requireOwnedBusiness } from "./tenant";

/**
 * Tenant isolation against a real Postgres. A mock would only prove we *called*
 * a where() clause; this proves the SQL actually filters by owner.
 */

async function createUser(id: string) {
  await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  return id;
}

async function createBusiness(ownerId: string, name: string) {
  const [row] = await db
    .insert(businesses)
    .values({ ownerId, name, publicKey: generatePublicKey() })
    .returning();
  return row!;
}

describe("tenant access", () => {
  let alice: string;
  let bob: string;

  beforeEach(async () => {
    await db.execute(sql`truncate table businesses, "user" cascade`);
    alice = await createUser("alice");
    bob = await createUser("bob");
  });

  it("returns a business to its owner", async () => {
    const clinic = await createBusiness(alice, "Alice Dental");
    expect(await getOwnedBusiness(alice, clinic.id)).toMatchObject({
      id: clinic.id,
      name: "Alice Dental",
    });
  });

  it("does not return another user's business", async () => {
    const salon = await createBusiness(bob, "Bob's Salon");
    expect(await getOwnedBusiness(alice, salon.id)).toBeNull();
  });

  it("returns null for an ID that doesn't exist", async () => {
    expect(await getOwnedBusiness(alice, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  it("returns null for a malformed ID instead of throwing", async () => {
    expect(await getOwnedBusiness(alice, "not-a-uuid'; drop table businesses;--")).toBeNull();
  });

  it("requireOwnedBusiness responds 404 (not 403) for someone else's business", async () => {
    const salon = await createBusiness(bob, "Bob's Salon");
    await expect(requireOwnedBusiness(alice, salon.id)).rejects.toMatchObject({
      digest: expect.stringContaining("404"),
    });
  });

  it("deleting a user deletes their businesses (cascade)", async () => {
    const clinic = await createBusiness(alice, "Alice Dental");
    await db.execute(sql`delete from "user" where id = ${alice}`);
    expect(await getOwnedBusiness(alice, clinic.id)).toBeNull();
  });
});

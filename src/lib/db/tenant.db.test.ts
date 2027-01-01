import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { PUBLIC_KEY_PATTERN } from "@/lib/business/public-key";
import { DEFAULT_OPENING_HOURS, type BusinessSettingsInput } from "@/lib/business/settings";
import { db } from "./client";
import { user } from "./schema";
import {
  createBusiness,
  getOwnedBusiness,
  listOwnedBusinesses,
  requireOwnedBusiness,
  updateOwnedBusiness,
} from "./tenant";

/**
 * Tenant isolation against a real Postgres. A mock would only prove we *called*
 * a where() clause; this proves the SQL actually filters by owner.
 */

async function createUser(id: string) {
  await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  return id;
}

function settings(overrides: Partial<BusinessSettingsInput> = {}): BusinessSettingsInput {
  return {
    name: "Test Business",
    type: "clinic",
    timezone: "America/Chicago",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: [],
    ...overrides,
  };
}

describe("tenant access", () => {
  let alice: string;
  let bob: string;

  beforeEach(async () => {
    await db.execute(sql`truncate table businesses, "user" cascade`);
    alice = await createUser("alice");
    bob = await createUser("bob");
  });

  describe("read", () => {
    it("returns a business to its owner", async () => {
      const clinic = await createBusiness(alice, settings({ name: "Alice Dental" }));
      expect(await getOwnedBusiness(alice, clinic.id)).toMatchObject({
        id: clinic.id,
        name: "Alice Dental",
      });
    });

    it("does not return another user's business", async () => {
      const salon = await createBusiness(bob, settings({ name: "Bob's Salon" }));
      expect(await getOwnedBusiness(alice, salon.id)).toBeNull();
    });

    it("returns null for an ID that doesn't exist", async () => {
      expect(await getOwnedBusiness(alice, "00000000-0000-4000-8000-000000000000")).toBeNull();
    });

    it("returns null for a malformed ID instead of throwing", async () => {
      expect(await getOwnedBusiness(alice, "not-a-uuid'; drop table businesses;--")).toBeNull();
    });

    it("requireOwnedBusiness responds 404 (not 403) for someone else's business", async () => {
      const salon = await createBusiness(bob, settings());
      await expect(requireOwnedBusiness(alice, salon.id)).rejects.toMatchObject({
        digest: expect.stringContaining("404"),
      });
    });

    it("lists only the user's own businesses", async () => {
      await createBusiness(alice, settings({ name: "A1" }));
      await createBusiness(bob, settings({ name: "B1" }));
      await createBusiness(alice, settings({ name: "A2" }));
      const names = (await listOwnedBusinesses(alice)).map((b) => b.name);
      expect(names).toEqual(["A1", "A2"]);
    });
  });

  describe("create", () => {
    it("sets the owner and a unique public key on the server", async () => {
      const a = await createBusiness(alice, settings());
      const b = await createBusiness(alice, settings());
      expect(a.ownerId).toBe(alice);
      expect(a.publicKey).toMatch(PUBLIC_KEY_PATTERN);
      expect(a.publicKey).not.toBe(b.publicKey);
    });
  });

  describe("update", () => {
    it("updates the owner's business", async () => {
      const clinic = await createBusiness(alice, settings({ name: "Old" }));
      const updated = await updateOwnedBusiness(
        alice,
        clinic.id,
        settings({ name: "New", allowedOrigins: ["https://alice.example"] }),
      );
      expect(updated).toMatchObject({ name: "New", allowedOrigins: ["https://alice.example"] });
      expect(updated?.publicKey).toBe(clinic.publicKey);
    });

    it("cannot update another user's business (IDOR)", async () => {
      const salon = await createBusiness(bob, settings({ name: "Bob's Salon" }));
      expect(await updateOwnedBusiness(alice, salon.id, settings({ name: "Hacked" }))).toBeNull();
      expect((await getOwnedBusiness(bob, salon.id))?.name).toBe("Bob's Salon");
    });

    it("returns null for a malformed ID", async () => {
      expect(await updateOwnedBusiness(alice, "nope", settings())).toBeNull();
    });
  });

  it("deleting a user deletes their businesses (cascade)", async () => {
    const clinic = await createBusiness(alice, settings());
    await db.execute(sql`delete from "user" where id = ${alice}`);
    expect(await getOwnedBusiness(alice, clinic.id)).toBeNull();
  });
});

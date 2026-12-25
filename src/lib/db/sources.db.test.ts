import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "./client";
import { sources, user } from "./schema";
import { addSource, deleteSource, listSources } from "./sources";
import { createBusiness } from "./tenant";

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
  const aliceBiz = await createBusiness("alice", { ...base, name: "Alice Dental" });
  const bobBiz = await createBusiness("bob", { ...base, name: "Bob's Salon" });
  return { aliceBiz, bobBiz };
}

const faq = { type: "faq" as const, title: "FAQ", content: "Q: Walk-ins? A: Yes, until 4pm." };

describe("knowledge sources (tenant-scoped)", () => {
  let aliceBiz: Awaited<ReturnType<typeof setup>>["aliceBiz"];
  let bobBiz: Awaited<ReturnType<typeof setup>>["bobBiz"];

  beforeEach(async () => {
    ({ aliceBiz, bobBiz } = await setup());
  });

  it("adds all three types and lists them newest first, with content length", async () => {
    await addSource("alice", aliceBiz.id, { type: "url", url: "https://alicedental.example/" });
    await addSource("alice", aliceBiz.id, faq);
    await addSource("alice", aliceBiz.id, {
      type: "file",
      fileName: "prices.pdf",
      byteSize: 12_345,
      content: "Cleaning $120. Whitening $300.",
    });

    const list = await listSources("alice", aliceBiz.id);
    expect(list.map((s) => s.type)).toEqual(["file", "faq", "url"]);
    expect(list.every((s) => s.status === "pending")).toBe(true);
    expect(list[0]).toMatchObject({ title: "prices.pdf", byteSize: 12_345, contentChars: 30 });
    expect(list[2]).toMatchObject({ title: "alicedental.example", contentChars: null });
  });

  it("can't add a source to someone else's business", async () => {
    expect(await addSource("alice", bobBiz.id, faq)).toEqual({ ok: false, error: "not_found" });
    expect(await listSources("bob", bobBiz.id)).toHaveLength(0);
  });

  it("can't list someone else's sources", async () => {
    await addSource("bob", bobBiz.id, faq);
    expect(await listSources("alice", bobBiz.id)).toEqual([]);
  });

  it("can't delete someone else's source (IDOR)", async () => {
    const added = await addSource("bob", bobBiz.id, faq);
    const sourceId = added.ok ? added.source.id : "";
    // Even when passing Bob's own business ID alongside it:
    expect(await deleteSource("alice", bobBiz.id, sourceId)).toBe(false);
    expect(await deleteSource("alice", aliceBiz.id, sourceId)).toBe(false);
    expect(await listSources("bob", bobBiz.id)).toHaveLength(1);
  });

  it("deletes the owner's source", async () => {
    const added = await addSource("alice", aliceBiz.id, faq);
    expect(await deleteSource("alice", aliceBiz.id, added.ok ? added.source.id : "")).toBe(true);
    expect(await listSources("alice", aliceBiz.id)).toEqual([]);
  });

  it("rejects the same website twice for one business, but not across businesses", async () => {
    const url = { type: "url" as const, url: "https://shared.example/" };
    expect((await addSource("alice", aliceBiz.id, url)).ok).toBe(true);
    expect(await addSource("alice", aliceBiz.id, url)).toEqual({ ok: false, error: "duplicate" });
    expect((await addSource("bob", bobBiz.id, url)).ok).toBe(true);
  });

  it("the database enforces type-specific fields (check constraint)", async () => {
    await expect(
      db.insert(sources).values({ businessId: aliceBiz.id, type: "url", title: "no url" }),
    ).rejects.toThrow();
  });

  it("returns empty/false for malformed IDs instead of throwing", async () => {
    expect(await listSources("alice", "nope")).toEqual([]);
    expect(await deleteSource("alice", aliceBiz.id, "nope")).toBe(false);
  });

  it("deleting a business deletes its sources (cascade)", async () => {
    await addSource("alice", aliceBiz.id, faq);
    await db.execute(sql`delete from businesses where id = ${aliceBiz.id}`);
    expect(await db.select().from(sources)).toHaveLength(0);
  });
});

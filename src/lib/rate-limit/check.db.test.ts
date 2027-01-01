import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { hitRateLimit, pruneRateLimits } from "@/lib/db/rate-limits";
import { rateLimits } from "@/lib/db/schema";
import { checkRateLimits } from "./check";
import { RATE_LIMITS } from "./limits";

beforeEach(async () => {
  await db.execute(sql`truncate table rate_limits`);
});

const NOW = new Date("2027-01-01T12:04:30Z");
const { max } = RATE_LIMITS.chatPerIp;

describe("checkRateLimits", () => {
  it("allows up to max requests in a window, then refuses with the seconds left", async () => {
    for (let i = 0; i < max; i++) {
      expect(await checkRateLimits([{ limit: "chatPerIp", subject: "a" }], NOW)).toEqual({
        ok: true,
      });
    }
    expect(await checkRateLimits([{ limit: "chatPerIp", subject: "a" }], NOW)).toEqual({
      ok: false,
      limit: "chatPerIp",
      retryAfterSeconds: 30,
    });
  });

  it("counts each subject separately", async () => {
    for (let i = 0; i < max; i++) {
      await checkRateLimits([{ limit: "chatPerIp", subject: "a" }], NOW);
    }
    expect((await checkRateLimits([{ limit: "chatPerIp", subject: "b" }], NOW)).ok).toBe(true);
  });

  it("starts fresh in the next window", async () => {
    for (let i = 0; i <= max; i++) {
      await checkRateLimits([{ limit: "chatPerIp", subject: "a" }], NOW);
    }
    const nextMinute = new Date("2027-01-01T12:05:00Z");
    expect((await checkRateLimits([{ limit: "chatPerIp", subject: "a" }], nextMinute)).ok).toBe(
      true,
    );
  });

  it("stops at the first exceeded limit, without charging the later ones", async () => {
    for (let i = 0; i < max; i++) {
      await checkRateLimits([{ limit: "chatPerIp", subject: "a" }], NOW);
    }
    const result = await checkRateLimits(
      [
        { limit: "chatPerIp", subject: "a" },
        { limit: "chatPerBusiness", subject: "biz" },
      ],
      NOW,
    );
    expect(result).toMatchObject({ ok: false, limit: "chatPerIp" });
    const rows = await db.select().from(rateLimits);
    expect(rows.map((row) => row.key)).toEqual(["chatPerIp:a"]);
  });
});

describe("hitRateLimit", () => {
  it("counts concurrent hits exactly (atomic upsert, no lost updates)", async () => {
    const counts = await Promise.all(Array.from({ length: 25 }, () => hitRateLimit("k", NOW)));
    expect([...counts].sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
  });
});

describe("pruneRateLimits", () => {
  it("deletes only windows that started before the cutoff", async () => {
    await hitRateLimit("old", new Date("2026-12-28T00:00:00Z"));
    await hitRateLimit("new", NOW);
    expect(await pruneRateLimits(new Date("2026-12-30T00:00:00Z"))).toBe(1);
    const rows = await db.select().from(rateLimits);
    expect(rows.map((row) => row.key)).toEqual(["new"]);
  });
});

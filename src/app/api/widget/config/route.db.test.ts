import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "@/lib/db/client";
import { user, type Business } from "@/lib/db/schema";
import { createBusiness } from "@/lib/db/tenant";
import { GET, OPTIONS } from "./route";

let business: Business;

beforeEach(async () => {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  business = await createBusiness("alice", {
    name: "Maple Street Dental",
    type: "clinic",
    timezone: "America/Chicago",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: ["https://maple.example"],
  });
});

function request(method: "GET" | "OPTIONS", key: string, origin?: string) {
  const headers: Record<string, string> = origin ? { origin } : {};
  const req = new Request(`http://localhost/api/widget/config?key=${key}`, { method, headers });
  return method === "GET" ? GET(req) : OPTIONS(req);
}

describe("GET /api/widget/config", () => {
  it("answers an allowed site, with CORS headers for that site only", async () => {
    const response = await request("GET", business.publicKey, "https://maple.example");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ name: "Maple Street Dental" });
    expect(response.headers.get("access-control-allow-origin")).toBe("https://maple.example");
    expect(response.headers.get("vary")).toBe("Origin");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses other sites and callers without an Origin, with no CORS headers", async () => {
    for (const origin of ["https://evil.example", undefined]) {
      const response = await request("GET", business.publicKey, origin);
      expect(response.status).toBe(403);
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("404s an unknown or malformed key", async () => {
    expect(
      (await request("GET", "pk_aaaaaaaaaaaaaaaaaaaaaaaa", "https://maple.example")).status,
    ).toBe(404);
    expect((await request("GET", "nope", "https://maple.example")).status).toBe(404);
  });
});

describe("OPTIONS /api/widget/config", () => {
  it("allows the preflight only for allowed sites", async () => {
    const ok = await request("OPTIONS", business.publicKey, "https://maple.example");
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://maple.example");
    expect((await request("OPTIONS", business.publicKey, "https://evil.example")).status).toBe(403);
  });
});

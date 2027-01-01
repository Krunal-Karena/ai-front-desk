import { sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "@/lib/db/client";
import { user, type Business } from "@/lib/db/schema";
import { createBusiness } from "@/lib/db/tenant";
import { proxy } from "./proxy";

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

const visit = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`));

describe("proxy", () => {
  it("lets only the business's sites (and our own) frame its embed page", async () => {
    const response = await visit(`/embed/${business.publicKey}`);
    expect(response.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'self' https://maple.example",
    );
  });

  it("lets nobody frame the page of an unknown key", async () => {
    const response = await visit("/embed/pk_aaaaaaaaaaaaaaaaaaaaaaaa");
    expect(response.headers.get("content-security-policy")).toBe("frame-ancestors 'none'");
  });

  it("still sends visitors without a session from the dashboard to sign-in", async () => {
    const response = await visit("/dashboard");
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("http://localhost:3000/sign-in");
  });
});

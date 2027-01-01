import { and, asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "@/lib/db/client";
import { messages, rateLimits, user, type Business } from "@/lib/db/schema";
import { createBusiness } from "@/lib/db/tenant";
import { RATE_LIMITS, windowStart } from "@/lib/rate-limit/limits";
import { fakeEmbeddingProvider } from "../../../../test/fixtures/fake-embeddings";
import { fakeLLMProvider } from "../../../../test/fixtures/fake-llm";
import { POST } from "./route";

// No network in tests: the route's default model and embedder are swapped for fakes.
const llm = fakeLLMProvider({ pieces: ["Hi! How can I help?"] });
vi.mock("@/lib/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/llm")>()),
  getLLMProvider: () => llm.provider,
}));
vi.mock("@/lib/embeddings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/embeddings")>()),
  getEmbeddingProvider: () => fakeEmbeddingProvider().provider,
}));

// The signed-in user the route sees (null = a widget visitor without a session).
const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/lib/auth/auth", () => ({
  auth: {
    api: {
      getSession: async () => (session.userId ? { user: { id: session.userId } } : null),
    },
  },
}));

const SETTINGS = {
  type: "clinic" as const,
  timezone: "America/Chicago",
  openingHours: DEFAULT_OPENING_HOURS,
  appointmentMinutes: 30,
  handoffEmail: null,
  handoffPhone: null,
  allowedOrigins: [],
};

function chat(body: unknown, origin?: string, ip = "203.0.113.1") {
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-for": ip,
        ...(origin ? { origin } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** Parses an SSE body into [event, data] pairs. */
async function readEvents(response: Response) {
  const text = await response.text();
  return text
    .trim()
    .split("\n\n")
    .map((frame) => {
      const [eventLine, dataLine] = frame.split("\n");
      return [eventLine!.slice("event: ".length), JSON.parse(dataLine!.slice("data: ".length))];
    });
}

describe("POST /api/chat", () => {
  let business: Business;
  beforeEach(async () => {
    session.userId = null;
    await db.execute(sql`truncate table businesses, "user", rate_limits cascade`);
    await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
    business = await createBusiness("alice", { ...SETTINGS, name: "Maple Street Dental" });
  });

  it("streams a new conversation as SSE and continues it on the next turn", async () => {
    const first = await chat({ publicKey: business.publicKey, message: "Hello" });
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
    const events = await readEvents(first);
    expect(events.map(([name]) => name)).toEqual(["start", "sources", "delta", "done"]);
    const conversationId = events[0]![1].conversationId as string;

    const second = await chat({ publicKey: business.publicKey, conversationId, message: "Thanks" });
    expect((await readEvents(second))[0]![1]).toEqual({ conversationId });

    const rows = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.conversationId, conversationId))
      .orderBy(asc(messages.createdAt));
    expect(rows.map((r) => r.content)).toEqual([
      "Hello",
      "Hi! How can I help?",
      "Thanks",
      "Hi! How can I help?",
    ]);
  });

  it.each([
    ["not JSON", "{oops"],
    ["an empty message", { publicKey: "pk_x", message: "   " }],
    ["a message that is too long", { publicKey: "pk_x", message: "a".repeat(2001) }],
    ["a malformed conversation id", { publicKey: "pk_x", message: "hi", conversationId: "1" }],
  ])("rejects %s with 400", async (_, body) => {
    expect((await chat(body)).status).toBe(400);
  });

  it("accepts our own origin and refuses other websites' scripts", async () => {
    const ours = await chat(
      { publicKey: business.publicKey, message: "hi" },
      "http://localhost:3000",
    );
    expect(ours.status).toBe(200);
    await ours.text();
    const theirs = await chat(
      { publicKey: business.publicKey, message: "hi" },
      "https://evil.example",
    );
    expect(theirs.status).toBe(403);
    expect(await theirs.json()).toEqual({ error: "origin_not_allowed" });
  });

  it("returns 404 for an unknown key", async () => {
    const response = await chat({ publicKey: "pk_AAAAAAAAAAAAAAAAAAAAAAAA", message: "hi" });
    expect(response.status).toBe(404);
  });

  it("returns 404 for a conversation of another business", async () => {
    await db.insert(user).values({ id: "bob", name: "bob", email: "bob@example.com" });
    const other = await createBusiness("bob", { ...SETTINGS, name: "Bob's Clinic" });
    const start = await readEvents(await chat({ publicKey: other.publicKey, message: "hi" }));
    const response = await chat({
      publicKey: business.publicKey,
      conversationId: start[0]![1].conversationId,
      message: "Show me Bob's chat",
    });
    expect(response.status).toBe(404);
  });

  describe("debug details", () => {
    it("are refused without a session (a widget visitor)", async () => {
      const response = await chat({ publicKey: business.publicKey, message: "hi", debug: true });
      expect(response.status).toBe(403);
    });

    it("are refused to a signed-in user who doesn't own the business", async () => {
      await db.insert(user).values({ id: "bob", name: "bob", email: "bob@example.com" });
      session.userId = "bob";
      const response = await chat({ publicKey: business.publicKey, message: "hi", debug: true });
      expect(response.status).toBe(403);
    });

    it("stream to the owner", async () => {
      session.userId = "alice";
      const events = await readEvents(
        await chat({ publicKey: business.publicKey, message: "hi", debug: true }),
      );
      expect(events.map(([name]) => name)).toEqual([
        "start",
        "sources",
        "debug_retrieval",
        "delta",
        "debug_usage",
        "done",
      ]);
    });

    it("are left out unless asked for, even for the owner", async () => {
      session.userId = "alice";
      const events = await readEvents(await chat({ publicKey: business.publicKey, message: "hi" }));
      expect(events.map(([name]) => name)).not.toContain("debug_usage");
    });
  });

  describe("abuse controls", () => {
    it("refuses an IP over its per-minute limit with 429 and Retry-After; other IPs go on", async () => {
      const { max } = RATE_LIMITS.chatPerIp;
      // Invalid bodies are cheap, and still count: the IP check comes before parsing.
      for (let i = 0; i < max; i++) {
        expect((await chat({}, undefined, "198.51.100.9")).status).toBe(400);
      }
      const refused = await chat({}, undefined, "198.51.100.9");
      expect(refused.status).toBe(429);
      const body = await refused.json();
      expect(body.error).toBe("rate_limited");
      expect(Number(refused.headers.get("retry-after"))).toBe(body.retryAfterSeconds);
      expect(body.retryAfterSeconds).toBeGreaterThan(0);

      const other = await chat(
        { publicKey: business.publicKey, message: "hi" },
        undefined,
        "198.51.100.10",
      );
      expect(other.status).toBe(200);
    });

    it("refuses a conversation that used up its hourly messages", async () => {
      const first = await readEvents(
        await chat({ publicKey: business.publicKey, message: "Hello" }),
      );
      const conversationId = first[0]![1].conversationId as string;
      const { max, windowSeconds } = RATE_LIMITS.chatPerConversation;
      await db
        .update(rateLimits)
        .set({ count: max })
        .where(
          and(
            eq(rateLimits.key, `chatPerConversation:${conversationId}`),
            eq(rateLimits.windowStart, windowStart(new Date(), windowSeconds)),
          ),
        );

      const response = await chat(
        { publicKey: business.publicKey, conversationId, message: "again" },
        undefined,
        "198.51.100.11", // a new IP doesn't help
      );
      expect(response.status).toBe(429);
      // A new conversation still works.
      expect((await chat({ publicKey: business.publicKey, message: "hi" })).status).toBe(200);
    });

    it("refuses every visitor once the business's daily limit is reached", async () => {
      const { max, windowSeconds } = RATE_LIMITS.chatPerBusiness;
      await db.insert(rateLimits).values({
        key: `chatPerBusiness:${business.id}`,
        windowStart: windowStart(new Date(), windowSeconds),
        count: max,
      });
      const response = await chat({ publicKey: business.publicKey, message: "hi" });
      expect(response.status).toBe(429);
    });

    it("refuses an oversized body with 413 before parsing it", async () => {
      const response = await chat({ publicKey: business.publicKey, message: "x".repeat(20_000) });
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: "body_too_large" });
    });
  });
});

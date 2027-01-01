import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "@/lib/db/client";
import { messages, user, type Business } from "@/lib/db/schema";
import { createBusiness } from "@/lib/db/tenant";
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

function chat(body: unknown, origin?: string) {
  return POST(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(origin ? { origin } : {}) },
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
    await db.execute(sql`truncate table businesses, "user" cascade`);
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
});

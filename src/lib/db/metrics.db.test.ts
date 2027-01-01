import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "./client";
import { addMessage, requestHandoff, startConversation } from "./conversations";
import { getBusinessMetrics } from "./metrics";
import { leads, llmCalls, user, type Business } from "./schema";
import { createBusiness } from "./tenant";
import { getTranscript, listConversations } from "./transcripts";

const SETTINGS = {
  type: "clinic" as const,
  timezone: "America/Chicago",
  openingHours: DEFAULT_OPENING_HOURS,
  appointmentMinutes: 30,
  handoffEmail: null,
  handoffPhone: null,
  allowedOrigins: [],
};

let maple: Business;
let other: Business;

beforeEach(async () => {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  maple = await createBusiness("alice", { ...SETTINGS, name: "Maple Street Dental" });
  other = await createBusiness("alice", { ...SETTINGS, name: "Other Salon" });
});

/** One visitor turn: the question, an answer with timing and tools, and its model calls. */
async function turn(
  business: Business,
  conversationId: string,
  options: { ttftMs: number; latencyMs: number; tools?: { name: string; status: string }[] },
) {
  await addMessage(business.id, conversationId, { role: "user", content: "When are you open?" });
  await addMessage(business.id, conversationId, {
    role: "assistant",
    content: "Monday to Friday, 9 to 5.",
    toolCalls: (options.tools ?? []).map((t) => ({ ...t, ms: 5, input: {}, output: {} })),
    ttftMs: options.ttftMs,
    latencyMs: options.latencyMs,
  });
  const base = { businessId: business.id, conversationId, provider: "test", latencyMs: 100 };
  await db.insert(llmCalls).values([
    { ...base, kind: "embedding", model: "emb", inputTokens: 10, costUsd: 0.000001 },
    {
      ...base,
      kind: "chat",
      model: "chat",
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 900,
      costUsd: 0.002,
    },
  ]);
}

describe("getBusinessMetrics", () => {
  it("adds up activity, usage, cost per day, latency percentiles and tool usage", async () => {
    const first = await startConversation(maple.id);
    await turn(maple, first.id, {
      ttftMs: 400,
      latencyMs: 1000,
      tools: [{ name: "check_availability", status: "ok" }],
    });
    await turn(maple, first.id, {
      ttftMs: 600,
      latencyMs: 3000,
      tools: [
        { name: "check_availability", status: "ok" },
        { name: "book_appointment", status: "invalid_input" },
      ],
    });
    const second = await startConversation(maple.id);
    await turn(maple, second.id, { ttftMs: 500, latencyMs: 2000 });
    await requestHandoff(maple.id, second.id, "wants a person", new Date());
    await db.insert(leads).values({
      businessId: maple.id,
      conversationId: second.id,
      name: "Ana",
      phone: "555-0100",
      intent: "cleaning",
    });
    // Another business's activity must not count.
    const theirs = await startConversation(other.id);
    await turn(other, theirs.id, { ttftMs: 9000, latencyMs: 9000 });

    const metrics = await getBusinessMetrics(maple.id, "2000-01-01", maple.timezone);

    expect(metrics.activity).toEqual({
      conversations: 2,
      visitorMessages: 3,
      leads: 1,
      handoffs: 1,
    });
    const chat = metrics.usage.find((row) => row.kind === "chat")!;
    expect(chat).toMatchObject({ calls: 3, inputTokens: 300, cacheReadTokens: 2700 });
    expect(chat.costUsd).toBeCloseTo(0.006, 8);
    expect(metrics.costByDay).toHaveLength(1);
    expect(metrics.costByDay[0]!.costUsd).toBeCloseTo(0.006003, 8);

    // Latencies 1000, 2000, 3000 ms: the median is 2000; p95 interpolates to 2900.
    expect(metrics.latency).toEqual({
      answers: 3,
      ttftP50: 500,
      ttftP95: 590,
      totalP50: 2000,
      totalP95: 2900,
    });
    expect(metrics.tools).toEqual([
      { name: "check_availability", calls: 2, failed: 0 },
      { name: "book_appointment", calls: 1, failed: 1 },
    ]);
  });

  it("leaves out days before the range (local midnight in the business's timezone)", async () => {
    const convo = await startConversation(maple.id);
    await turn(maple, convo.id, { ttftMs: 100, latencyMs: 200 });
    // Dec 31, 23:30 in Chicago = Jan 1, 05:30 UTC: it belongs to Dec 31 locally.
    await db.update(llmCalls).set({ createdAt: new Date("2027-01-01T05:30:00Z") });

    const fromDec31 = await getBusinessMetrics(maple.id, "2026-12-31", maple.timezone);
    expect(fromDec31.costByDay.map((row) => row.day)).toEqual(["2026-12-31"]);
    const fromJan1 = await getBusinessMetrics(maple.id, "2027-01-01", maple.timezone);
    expect(fromJan1.costByDay).toEqual([]);
  });

  it("returns zeros and nulls for a business with no activity", async () => {
    const metrics = await getBusinessMetrics(maple.id, "2000-01-01", maple.timezone);
    expect(metrics.activity.conversations).toBe(0);
    expect(metrics.usage).toEqual([]);
    expect(metrics.latency).toEqual({
      answers: 0,
      ttftP50: null,
      ttftP95: null,
      totalP50: null,
      totalP95: null,
    });
    expect(metrics.tools).toEqual([]);
  });
});

describe("listConversations / getTranscript", () => {
  it("lists this business's chats, newest activity first, with cost and first message", async () => {
    const older = await startConversation(maple.id);
    await turn(maple, older.id, { ttftMs: 1, latencyMs: 2 });
    const newer = await startConversation(maple.id);
    await turn(maple, newer.id, { ttftMs: 1, latencyMs: 2 });
    await turn(other, (await startConversation(other.id)).id, { ttftMs: 1, latencyMs: 2 });

    const rows = await listConversations(maple.id);
    expect(rows.map((row) => row.id)).toEqual([newer.id, older.id]);
    expect(rows[0]).toMatchObject({
      firstMessage: "When are you open?",
      visitorMessages: 1,
      unpricedCalls: 0,
      leadName: null,
    });
    expect(rows[0]!.costUsd).toBeCloseTo(0.002001, 8);

    const page2 = await listConversations(maple.id, { before: rows[0]!.lastActivityAt });
    expect(page2.map((row) => row.id)).toEqual([older.id]);
  });

  it("returns a transcript with messages, calls and lead, and nothing for another business", async () => {
    const convo = await startConversation(maple.id);
    await turn(maple, convo.id, {
      ttftMs: 300,
      latencyMs: 900,
      tools: [{ name: "check_availability", status: "ok" }],
    });

    const transcript = await getTranscript(maple.id, convo.id);
    expect(transcript!.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(transcript!.messages[1]).toMatchObject({ ttftMs: 300, latencyMs: 900 });
    expect(transcript!.messages[1]!.toolCalls[0]!.name).toBe("check_availability");
    expect(transcript!.calls.map((c) => c.kind)).toEqual(["embedding", "chat"]);
    expect(transcript!.lead).toBeNull();

    expect(await getTranscript(other.id, convo.id)).toBeNull();
    expect(await getTranscript(maple.id, "not-a-uuid")).toBeNull();
  });
});

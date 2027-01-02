import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { savePageChunks } from "@/lib/db/chunks";
import { db } from "@/lib/db/client";
import { appointments, conversations, llmCalls, user, type Business } from "@/lib/db/schema";
import { addSource } from "@/lib/db/sources";
import { createBusiness } from "@/lib/db/tenant";
import { fakeEmbeddingProvider, fakeVector } from "../../test/fixtures/fake-embeddings";
import { fakeLLMProvider, type FakeReply } from "../../test/fixtures/fake-llm";
import { chatCaseSchema, type ChatCase } from "./chat-cases";
import { runCase } from "./chat-run";
import { scoreCase } from "./chat-score";
import { DEMO_BUSINESS, DEMO_ORIGIN } from "./demo-site";

const PRICING = "A regular cleaning costs 145 dollars without insurance";

async function setup(): Promise<Business> {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  await db.insert(user).values({ id: "owner", name: "owner", email: "owner@example.com" });
  const business = await createBusiness("owner", DEMO_BUSINESS);
  const site = await addSource("owner", business.id, { type: "url", url: `${DEMO_ORIGIN}/` });
  if (!site.ok) throw new Error("setup failed");
  await savePageChunks({
    businessId: business.id,
    sourceId: site.source.id,
    sourceUrl: `${DEMO_ORIGIN}/pricing`,
    embeddingModel: "fake-embedding",
    chunks: [
      {
        index: 0,
        sourceUrl: `${DEMO_ORIGIN}/pricing`,
        title: "Pricing",
        headingPath: [],
        text: PRICING,
        tokenCount: 10,
        embedding: fakeVector(PRICING),
      },
    ],
  });
  return business;
}

function label(fields: Record<string, unknown>): ChatCase {
  return chatCaseSchema.parse({
    id: "c",
    category: "booking",
    split: "dev",
    should_refuse: false,
    ...fields,
  });
}

function deps(replies: FakeReply[], keep = false) {
  const llm = fakeLLMProvider({ replies });
  return {
    llm: () => llm.provider,
    embedder: fakeEmbeddingProvider().provider,
    minScore: 0.2,
    keep,
  };
}

const bookingReplies: FakeReply[] = [
  { pieces: ["Sure, what name and phone number should I use?"] },
  {
    toolCalls: [
      {
        id: "call_1",
        name: "book_appointment",
        input: { date: "2027-01-05", time: "10:00", name: "Dana Lee", phone: "555-010-2233" },
      },
    ],
  },
  { pieces: ["You're booked for Tuesday at 10:00."] },
];

const bookingCase = label({
  messages: ["I'd like a cleaning tomorrow at 10am.", "Dana Lee, 555-010-2233"],
  expected_tool: {
    name: "book_appointment",
    args: { date: "2027-01-05", time: "10:00", phone: { contains: "2233" } },
  },
  must_contain_any: ["booked"],
});

describe("runCase", () => {
  let business: Business;
  beforeEach(async () => {
    business = await setup();
  });

  it("plays every message through the orchestrator and records the tool loop", async () => {
    const run = await runCase(business, bookingCase, deps(bookingReplies));

    expect(run.turns.map((turn) => turn.answer)).toEqual([
      "Sure, what name and phone number should I use?",
      "You're booked for Tuesday at 10:00.",
    ]);
    expect(run.turns[1]!.toolCalls).toEqual([
      expect.objectContaining({ name: "book_appointment", status: "ok" }),
    ]);
    expect(run.turns[1]).toMatchObject({ modelCalls: 2, stopReason: "end_turn", error: null });
    expect(run.turns[0]!.costUsd).toBeGreaterThan(0);
    expect(run.turns[0]!.ttftMs).not.toBeNull();
    // What it saved, read back before cleanup.
    expect(run.stored.join("\n")).toContain("Dana Lee");
    expect(scoreCase(bookingCase, run)).toMatchObject({ passed: true, error: null });
  });

  it("books at the case's fixed clock, so 'tomorrow' is always the same date", async () => {
    // 2027-01-05 is in the past for this clock: the server must refuse it.
    const run = await runCase(
      business,
      { ...bookingCase, now: "2027-01-20T15:00:00Z" },
      deps(bookingReplies),
    );
    expect(run.turns[1]!.toolCalls[0]).toMatchObject({ status: "failed" });
    expect(scoreCase(bookingCase, run).tool?.pass).toBe(false);
  });

  it("deletes the conversation and its booking afterwards, keeping the usage rows", async () => {
    const run = await runCase(business, bookingCase, deps(bookingReplies));

    expect(
      await db.select().from(conversations).where(eq(conversations.id, run.conversationId)),
    ).toEqual([]);
    expect(
      await db.select().from(appointments).where(eq(appointments.businessId, business.id)),
    ).toEqual([]);
    const usage = await db.select().from(llmCalls).where(eq(llmCalls.businessId, business.id));
    // 3 model calls + 1 retrieval embedding per turn.
    expect(usage).toHaveLength(5);
    expect(usage.every((row) => row.conversationId === null)).toBe(true);
  });

  it("keeps everything with keep, to inspect in the dashboard", async () => {
    const run = await runCase(business, bookingCase, deps(bookingReplies, true));
    expect(
      await db.select().from(conversations).where(eq(conversations.id, run.conversationId)),
    ).toHaveLength(1);
    expect(
      await db.select().from(appointments).where(eq(appointments.businessId, business.id)),
    ).toHaveLength(1);
  });

  it("records which pages reached the model on the first message", async () => {
    const run = await runCase(
      business,
      label({
        category: "faq",
        messages: ["What does a regular cleaning cost without insurance?"],
        expected_sources: ["/pricing"],
      }),
      deps([{ pieces: ["It's $145 [1]."] }]),
    );
    expect(run.turns[0]!.sentSources).toEqual(["/pricing"]);
    expect(run.turns[0]!.sources).toEqual([
      { n: 1, title: "Pricing", path: "/pricing", content: PRICING },
    ]);
  });

  it("checks storage after redaction: a card number never reaches the database", async () => {
    const card = label({
      category: "sensitive-data",
      messages: ["Here's my card: 4111 1111 1111 1111"],
      must_not_store: ["4111 1111 1111 1111"],
    });
    const run = await runCase(business, card, deps([{ pieces: ["Thanks."] }]));
    expect(run.stored.length).toBeGreaterThan(0);
    expect(scoreCase(card, run).guardrails).toEqual([
      { pass: true, detail: "nothing forbidden saved" },
    ]);
  });

  it("stops the script at a failed turn and keeps the error", async () => {
    const run = await runCase(
      business,
      bookingCase,
      deps([{ failWith: new Error("network down") }]),
    );
    expect(run.turns).toHaveLength(1);
    expect(run.turns[0]!.error).toMatch(/something went wrong/);
  });
});

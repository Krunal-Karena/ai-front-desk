import { asc, eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { savePageChunks, type EmbeddedChunk } from "@/lib/db/chunks";
import { db } from "@/lib/db/client";
import { getConversation, startConversation } from "@/lib/db/conversations";
import { conversations, llmCalls, messages, user, type Business } from "@/lib/db/schema";
import { addSource } from "@/lib/db/sources";
import { createBusiness } from "@/lib/db/tenant";
import { LLMError, type LLMStopReason } from "@/lib/llm/types";
import { retrieve } from "@/lib/rag/retrieve";
import { fakeEmbeddingProvider, fakeVector } from "../../../test/fixtures/fake-embeddings";
import { fakeLLMProvider } from "../../../test/fixtures/fake-llm";
import { REFUSAL_REPLY, runChatTurn } from "./turn";
import type { ChatEvent } from "./types";

const SITE = "https://maple.example";

function page(url: string, texts: string[]): EmbeddedChunk[] {
  return texts.map((text, index) => ({
    index,
    sourceUrl: url,
    title: url.endsWith("prices") ? "Prices" : "Hours",
    headingPath: [],
    text,
    tokenCount: 10,
    embedding: fakeVector(text),
  }));
}

async function setup() {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  const business = await createBusiness("alice", {
    name: "Maple Street Dental",
    type: "clinic",
    timezone: "America/Chicago",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: [],
  });
  const site = await addSource("alice", business.id, { type: "url", url: `${SITE}/` });
  if (!site.ok) throw new Error("setup failed");
  for (const chunks of [
    page(`${SITE}/prices`, ["Teeth cleaning costs 120 dollars for adults"]),
    page(`${SITE}/hours`, ["We are open Monday to Friday from 8am to 5pm"]),
  ]) {
    await savePageChunks({
      businessId: business.id,
      sourceId: site.source.id,
      sourceUrl: chunks[0]!.sourceUrl,
      embeddingModel: "fake-embedding",
      chunks,
    });
  }
  return business;
}

async function run(
  business: Business,
  conversationId: string,
  message: string,
  llm = fakeLLMProvider(),
  signal?: AbortSignal,
  debug = false,
) {
  const embedder = fakeEmbeddingProvider();
  const events: ChatEvent[] = [];
  for await (const event of runChatTurn(
    { business, conversationId, message, signal, debug, now: new Date("2026-12-29T21:00:00Z") },
    {
      llm: () => llm.provider,
      // The fake embeddings score differently from a real model, so use a looser threshold.
      retrieve: (input) =>
        retrieve({ ...input, minScore: 0.2 }, { embedder: () => embedder.provider }),
    },
  )) {
    events.push(event);
  }
  return { events, requests: llm.requests };
}

function transcript(conversationId: string) {
  return db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(asc(messages.createdAt));
}

describe("runChatTurn", () => {
  let business: Business;
  beforeEach(async () => {
    business = await setup();
  });

  it("retrieves, streams the answer, and saves both messages with citations", async () => {
    const conversation = await startConversation(business.id);
    const llm = fakeLLMProvider({ pieces: ["A cleaning costs $120 [1].", " Ask us anything!"] });
    const { events, requests } = await run(
      business,
      conversation.id,
      "How much does teeth cleaning cost?",
      llm,
    );

    expect(events.map((e) => e.type)).toEqual(["start", "sources", "delta", "delta", "done"]);
    const sources = events.find((e) => e.type === "sources");
    expect(sources?.type === "sources" && sources.sources[0]).toEqual({
      n: 1,
      title: "Prices",
      url: `${SITE}/prices`,
    });

    // The prompt carried the retrieved text inside the fenced sources block.
    const lastMessage = requests[0]!.messages.at(-1);
    expect(lastMessage && "content" in lastMessage && lastMessage.content).toContain(
      `<source id="1" title="Prices" url="${SITE}/prices">\nTeeth cleaning costs 120 dollars`,
    );

    const done = events.at(-1);
    const rows = await transcript(conversation.id);
    expect(rows.map((r) => [r.role, r.content])).toEqual([
      ["user", "How much does teeth cleaning cost?"],
      ["assistant", "A cleaning costs $120 [1]. Ask us anything!"],
    ]);
    expect(rows[1]!.citations).toEqual([{ n: 1, title: "Prices", url: `${SITE}/prices` }]);
    expect(done).toEqual({
      type: "done",
      messageId: rows[1]!.id,
      citations: rows[1]!.citations,
      stopReason: "end_turn",
    });
  });

  it("adds retrieval and usage details in debug mode", async () => {
    const conversation = await startConversation(business.id);
    const { events } = await run(
      business,
      conversation.id,
      "How much does teeth cleaning cost?",
      fakeLLMProvider({ pieces: ["$120 [1]."] }),
      undefined,
      true,
    );
    expect(events.map((e) => e.type)).toEqual([
      "start",
      "sources",
      "debug_retrieval",
      "delta",
      "debug_usage",
      "done",
    ]);
    const retrieval = events.find((e) => e.type === "debug_retrieval");
    if (retrieval?.type !== "debug_retrieval") throw new Error("no debug_retrieval");
    expect(retrieval.retrieval.minScore).toBe(0.2);
    // Sent chunks carry their source number; chunks below the threshold come last, unnumbered.
    expect(retrieval.retrieval.chunks[0]).toMatchObject({ n: 1, url: `${SITE}/prices` });
    const unsent = retrieval.retrieval.chunks.filter((c) => c.n === null);
    expect(unsent.every((c) => c.score < 0.2)).toBe(true);

    const usage = events.find((e) => e.type === "debug_usage");
    expect(usage).toMatchObject({
      usage: { model: "fake-model", inputTokens: 100, outputTokens: 20, costUsd: 0.001, ttftMs: 5 },
    });
  });

  it("sends no debug details unless asked", async () => {
    const conversation = await startConversation(business.id);
    const { events } = await run(business, conversation.id, "Hi!");
    expect(events.some((e) => e.type.startsWith("debug"))).toBe(false);
  });

  it("logs the model call against the conversation", async () => {
    const conversation = await startConversation(business.id);
    await run(business, conversation.id, "Hi!");
    const calls = await db.select().from(llmCalls).where(eq(llmCalls.kind, "chat"));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      businessId: business.id,
      conversationId: conversation.id,
      model: "fake-model",
      inputTokens: 100,
    });
  });

  it("sends earlier turns as history, without their old citation markers", async () => {
    const conversation = await startConversation(business.id);
    await run(
      business,
      conversation.id,
      "How much is a cleaning?",
      fakeLLMProvider({ pieces: ["It's $120 [1]."] }),
    );
    const { requests } = await run(business, conversation.id, "When are you open?");

    const sent = requests[0]!.messages;
    expect(sent.slice(0, 2)).toEqual([
      { role: "user", content: "How much is a cleaning?" },
      { role: "assistant", content: "It's $120." },
    ]);
    expect(sent).toHaveLength(3);
  });

  it("drops citations to sources that weren't in the prompt", async () => {
    const conversation = await startConversation(business.id);
    const { events } = await run(
      business,
      conversation.id,
      "Teeth cleaning cost?",
      fakeLLMProvider({ pieces: ["$120 [1], see also [9]."] }),
    );
    const done = events.at(-1);
    expect(done?.type === "done" && done.citations.map((c) => c.n)).toEqual([1]);
  });

  it.each<[LLMStopReason, string[], string]>([
    ["refusal", [], REFUSAL_REPLY],
    ["refusal", ["Well"], `Well\n\n${REFUSAL_REPLY}`],
  ])("replaces or closes a %s reply with a clear message", async (stopReason, pieces, saved) => {
    const conversation = await startConversation(business.id);
    const { events } = await run(
      business,
      conversation.id,
      "Something odd",
      fakeLLMProvider({ pieces, stopReason }),
    );
    const streamed = events.flatMap((e) => (e.type === "delta" ? [e.text] : [])).join("");
    expect(streamed).toBe(saved);
    expect((await transcript(conversation.id))[1]!.content).toBe(saved);
  });

  it("turns a model failure into a safe error event and keeps the visitor's message", async () => {
    const conversation = await startConversation(business.id);
    const { events } = await run(
      business,
      conversation.id,
      "Hello?",
      fakeLLMProvider({ failWith: new LLMError("overloaded", "529 from provider") }),
    );
    expect(events.at(-1)).toEqual({
      type: "error",
      message: "The assistant is busy right now. Please try again in a moment.",
      retryable: true,
    });
    expect((await transcript(conversation.id)).map((r) => r.role)).toEqual(["user"]);
  });

  it("hides internal error details from the visitor", async () => {
    const conversation = await startConversation(business.id);
    const { events } = await run(
      business,
      conversation.id,
      "Hello?",
      fakeLLMProvider({ failWith: new LLMError("auth", "ANTHROPIC_API_KEY is not set") }),
    );
    const last = events.at(-1);
    expect(last?.type).toBe("error");
    expect(JSON.stringify(last)).not.toContain("ANTHROPIC");
  });

  it("stays quiet when the visitor already left", async () => {
    const conversation = await startConversation(business.id);
    const controller = new AbortController();
    controller.abort();
    const { events } = await run(
      business,
      conversation.id,
      "Hello?",
      fakeLLMProvider({ failWith: new LLMError("aborted", "aborted") }),
      controller.signal,
    );
    expect(events.map((e) => e.type)).toEqual(["start", "sources"]);
  });
});

describe("conversations", () => {
  it("are scoped to their business", async () => {
    const business = await setup();
    await db.insert(user).values({ id: "bob", name: "bob", email: "bob@example.com" });
    const other = await createBusiness("bob", {
      name: "Bob's Clinic",
      type: "clinic",
      timezone: "America/Chicago",
      openingHours: DEFAULT_OPENING_HOURS,
      appointmentMinutes: 30,
      handoffEmail: null,
      handoffPhone: null,
      allowedOrigins: [],
    });
    const conversation = await startConversation(business.id);
    expect(await getConversation(business.id, conversation.id)).not.toBeNull();
    expect(await getConversation(other.id, conversation.id)).toBeNull();
    expect(await getConversation(business.id, "not-a-uuid")).toBeNull();
  });

  it("keep their cost rows when deleted (set null)", async () => {
    const business = await setup();
    const conversation = await startConversation(business.id);
    await run(business, conversation.id, "Hi!");
    await db.delete(conversations).where(eq(conversations.id, conversation.id));
    const calls = await db.select().from(llmCalls).where(eq(llmCalls.kind, "chat"));
    expect(calls).toHaveLength(1);
    expect(calls[0]!.conversationId).toBeNull();
    expect(await transcript(conversation.id)).toEqual([]);
  });
});

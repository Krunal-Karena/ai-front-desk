import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_OPENING_HOURS } from "@/lib/business/settings";
import { db } from "./client";
import { recordLLMCall } from "./llm-calls";
import { llmCalls, user } from "./schema";
import { createBusiness } from "./tenant";

async function setup() {
  await db.execute(sql`truncate table businesses, "user" cascade`);
  await db.insert(user).values({ id: "alice", name: "alice", email: "alice@example.com" });
  return createBusiness("alice", {
    name: "Maple Street Dental",
    type: "clinic",
    timezone: "America/Chicago",
    openingHours: DEFAULT_OPENING_HOURS,
    appointmentMinutes: 30,
    handoffEmail: null,
    handoffPhone: null,
    allowedOrigins: [],
  });
}

describe("recordLLMCall", () => {
  let businessId: string;
  beforeEach(async () => {
    businessId = (await setup()).id;
  });

  it("stores a call with exact cost and defaults for missing token counts", async () => {
    await recordLLMCall({
      businessId,
      kind: "chat",
      provider: "anthropic",
      model: "claude-opus-5-5",
      servedModel: "claude-opus-5-5",
      stopReason: "end_turn",
      inputTokens: 1200,
      outputTokens: 80,
      costUsd: 0.0064,
      ttftMs: 410,
      latencyMs: 1900,
    });

    const [row] = await db.select().from(llmCalls);
    expect(row).toMatchObject({
      businessId,
      conversationId: null,
      kind: "chat",
      inputTokens: 1200,
      outputTokens: 80,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.0064,
      ttftMs: 410,
      latencyMs: 1900,
      error: null,
    });
  });

  it("keeps an unknown cost as null, not zero", async () => {
    await recordLLMCall({ businessId, kind: "chat", provider: "x", model: "m", latencyMs: 5 });
    const [row] = await db.select().from(llmCalls);
    expect(row?.costUsd).toBeNull();
  });

  it("never throws when the write fails (it logs instead)", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    // Unknown business: the foreign key rejects the row.
    await expect(
      recordLLMCall({
        businessId: randomUUID(),
        kind: "embedding",
        provider: "openai",
        model: "m",
        latencyMs: 1,
      }),
    ).resolves.toBeUndefined();
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
    expect(await db.select().from(llmCalls)).toEqual([]);
  });

  it("is removed with its business", async () => {
    await recordLLMCall({ businessId, kind: "chat", provider: "x", model: "m", latencyMs: 5 });
    await db.execute(sql`delete from businesses where id = ${businessId}`);
    expect(await db.select().from(llmCalls)).toEqual([]);
  });
});

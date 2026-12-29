import { describe, expect, it, vi } from "vitest";
import type { NewLLMCall } from "@/lib/db/schema";
import { fakeEmbeddingProvider } from "../../../test/fixtures/fake-embeddings";
import { withEmbeddingLogging } from "./logging";

// The real recorder writes to Postgres; these tests pass their own instead.
vi.mock("@/lib/db/llm-calls", () => ({ recordLLMCall: vi.fn() }));

function recorder() {
  const rows: NewLLMCall[] = [];
  return { rows, record: async (row: NewLLMCall) => void rows.push(row) };
}

describe("withEmbeddingLogging", () => {
  it("returns the provider's result and logs its usage", async () => {
    const { provider } = fakeEmbeddingProvider();
    const { rows, record } = recorder();
    const logged = withEmbeddingLogging(provider, { businessId: "biz-1" }, record);

    const result = await logged.embed(["hello", "world"]);

    expect(result.vectors).toHaveLength(2);
    expect(logged.model).toBe(provider.model);
    expect(rows).toEqual([
      {
        businessId: "biz-1",
        conversationId: null,
        kind: "embedding",
        provider: "fake",
        model: "fake-embedding",
        servedModel: "fake-embedding",
        inputTokens: 0,
        costUsd: 0,
        latencyMs: 0,
      },
    ]);
  });

  it("logs a failed call, then rethrows", async () => {
    const { provider } = fakeEmbeddingProvider({ failWith: "quota exceeded" });
    const { rows, record } = recorder();
    const logged = withEmbeddingLogging(provider, { businessId: "biz-1" }, record);

    await expect(logged.embed(["hello"])).rejects.toThrow("quota exceeded");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "embedding", error: "quota exceeded" });
  });
});

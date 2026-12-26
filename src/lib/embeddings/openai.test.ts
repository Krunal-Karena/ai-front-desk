import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "./models";
import { createOpenAIEmbeddingProvider } from "./openai";

/**
 * The real OpenAI SDK, pointed at a local fake server. This tests what our code actually
 * sends and how it handles real HTTP responses (including the SDK's retries), with no
 * network or API key.
 */

type EmbeddingRequest = {
  model: string;
  input: string[];
  dimensions?: number;
  encoding_format?: string;
};

type Reply = { status: number; headers?: Record<string, string>; body: unknown };

let server: Server;
let baseURL: string;
let requests: EmbeddingRequest[];
/** Replies to use for the next requests, in order; after that, a normal success. */
let queued: Reply[];
/** Lets a test reorder or reshape a successful reply. */
let shapeData: (data: { index: number; embedding: number[] }[]) => unknown[];

/** A deterministic vector per text: its first number encodes the text's length. */
function fakeVector(text: string, dimensions = EMBEDDING_DIMENSIONS): number[] {
  return Array.from({ length: dimensions }, (_, i) => (i === 0 ? text.length : 0));
}

async function readJson(req: IncomingMessage): Promise<EmbeddingRequest> {
  let body = "";
  for await (const part of req) body += String(part);
  return JSON.parse(body) as EmbeddingRequest;
}

function success(request: EmbeddingRequest): Reply {
  const data = request.input.map((text, index) => ({
    object: "embedding",
    index,
    embedding: fakeVector(text),
  }));
  const tokens = request.input.reduce((sum, text) => sum + text.split(" ").length, 0);
  return {
    status: 200,
    body: {
      object: "list",
      model: request.model,
      data: shapeData(data),
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    },
  };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    void readJson(req).then((request) => {
      requests.push(request);
      const reply = queued.shift() ?? success(request);
      res.writeHead(reply.status, { "content-type": "application/json", ...reply.headers });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  requests = [];
  queued = [];
  shapeData = (data) => data;
});

function provider(options: { maxRetries?: number; maxInputs?: number } = {}) {
  return createOpenAIEmbeddingProvider({
    apiKey: "test-key",
    baseURL,
    maxRetries: options.maxRetries ?? 2,
    batchLimits: { maxInputs: options.maxInputs ?? 100, maxTokens: 100_000 },
  });
}

const rateLimited: Reply = {
  status: 429,
  // Real OpenAI responses carry this; the SDK waits that long before retrying.
  headers: { "retry-after-ms": "1" },
  body: { error: { message: "Rate limit reached", type: "requests" } },
};

describe("createOpenAIEmbeddingProvider", () => {
  it("sends the configured model, dimensions and float encoding", async () => {
    const result = await provider().embed(["hello world", "teeth cleaning"]);

    expect(requests).toEqual([
      {
        model: EMBEDDING_MODEL,
        input: ["hello world", "teeth cleaning"],
        dimensions: EMBEDDING_DIMENSIONS,
        encoding_format: "float",
      },
    ]);
    expect(result.vectors).toHaveLength(2);
    expect(result.vectors[0]![0]).toBe("hello world".length);
    expect(result.vectors[1]![0]).toBe("teeth cleaning".length);
  });

  it("reports usage: tokens from the API, cost from the price table, request count", async () => {
    const result = await provider().embed(["one two three", "four five"]);

    expect(result.usage).toMatchObject({
      model: EMBEDDING_MODEL,
      inputTokens: 5,
      requests: 1,
      costUsd: (5 / 1_000_000) * 0.02,
    });
    expect(result.usage.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("splits large inputs into batches and keeps the overall order", async () => {
    const texts = ["a", "bb", "ccc", "dddd", "eeeee"];
    const result = await provider({ maxInputs: 2 }).embed(texts);

    expect(requests.map((r) => r.input)).toEqual([["a", "bb"], ["ccc", "dddd"], ["eeeee"]]);
    expect(result.vectors.map((v) => v[0])).toEqual([1, 2, 3, 4, 5]);
    expect(result.usage.requests).toBe(3);
  });

  it("puts vectors in input order even if the API returns them shuffled", async () => {
    shapeData = (data) => [...data].reverse();
    const result = await provider().embed(["a", "bb", "ccc"]);
    expect(result.vectors.map((v) => v[0])).toEqual([1, 2, 3]);
  });

  it("makes no request for an empty list", async () => {
    const result = await provider().embed([]);
    expect(requests).toHaveLength(0);
    expect(result.vectors).toEqual([]);
    expect(result.usage).toMatchObject({ inputTokens: 0, requests: 0, costUsd: 0 });
  });

  it("retries a rate-limited (429) request, then succeeds", async () => {
    queued = [rateLimited, rateLimited];
    const result = await provider({ maxRetries: 2 }).embed(["hello"]);

    expect(requests).toHaveLength(3);
    expect(result.vectors).toHaveLength(1);
  });

  it("retries server errors (5xx)", async () => {
    queued = [
      { status: 503, headers: { "retry-after-ms": "1" }, body: { error: { message: "busy" } } },
    ];
    await provider().embed(["hello"]);
    expect(requests).toHaveLength(2);
  });

  it("gives up after maxRetries and throws the API error", async () => {
    queued = [rateLimited, rateLimited, rateLimited];
    await expect(provider({ maxRetries: 2 }).embed(["hello"])).rejects.toThrow(/Rate limit/);
    expect(requests).toHaveLength(3); // the first try + 2 retries
  });

  it("does not retry a request that can never succeed (401 bad key)", async () => {
    queued = [{ status: 401, body: { error: { message: "Incorrect API key provided" } } }];
    await expect(provider().embed(["hello"])).rejects.toThrow(/Incorrect API key/);
    expect(requests).toHaveLength(1);
  });

  it("rejects a response with the wrong number of vectors", async () => {
    shapeData = (data) => data.slice(1);
    await expect(provider().embed(["a", "bb"])).rejects.toThrow(/1 vectors for 2 inputs/);
  });

  it("rejects vectors of the wrong length (they wouldn't fit the database column)", async () => {
    shapeData = (data) => data.map((d) => ({ ...d, embedding: d.embedding.slice(0, 10) }));
    await expect(provider().embed(["a"])).rejects.toThrow(/Expected 1536 dimensions, got 10/);
  });
});

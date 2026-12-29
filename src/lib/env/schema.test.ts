import { describe, expect, it } from "vitest";
import { parseEnv } from "./schema";

const valid = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/ai_front_desk",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
};

describe("parseEnv", () => {
  it("returns typed values for a valid environment", () => {
    expect(parseEnv(valid)).toEqual({ ...valid, LLM_MODEL: "claude-opus-5-5", LLM_EFFORT: "low" });
  });

  it("treats ANTHROPIC_API_KEY as optional, and blank as unset", () => {
    expect(parseEnv(valid).ANTHROPIC_API_KEY).toBeUndefined();
    expect(parseEnv({ ...valid, ANTHROPIC_API_KEY: "" }).ANTHROPIC_API_KEY).toBeUndefined();
    expect(parseEnv({ ...valid, ANTHROPIC_API_KEY: "sk-ant-x" }).ANTHROPIC_API_KEY).toBe(
      "sk-ant-x",
    );
  });

  it("defaults the chat model and effort, blank included", () => {
    const parsed = parseEnv({ ...valid, LLM_MODEL: "", LLM_EFFORT: "" });
    expect(parsed.LLM_MODEL).toBe("claude-opus-5-5");
    expect(parsed.LLM_EFFORT).toBe("low");
    const set = parseEnv({ ...valid, LLM_MODEL: "claude-sonnet-5-6", LLM_EFFORT: "medium" });
    expect(set.LLM_MODEL).toBe("claude-sonnet-5-6");
    expect(set.LLM_EFFORT).toBe("medium");
  });

  it("rejects an unknown effort level", () => {
    expect(() => parseEnv({ ...valid, LLM_EFFORT: "extreme" })).toThrow(
      /LLM_EFFORT must be one of/,
    );
  });

  it("defaults NODE_ENV to development", () => {
    expect(parseEnv({ ...valid, NODE_ENV: undefined }).NODE_ENV).toBe("development");
  });

  it("accepts the postgresql:// scheme too", () => {
    const url = "postgresql://user:pw@db.example.com/app";
    expect(parseEnv({ ...valid, DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("reports a missing variable by name", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL is required/);
  });

  it("rejects a non-postgres URL", () => {
    expect(() => parseEnv({ ...valid, DATABASE_URL: "https://example.com" })).toThrow(
      /DATABASE_URL must be a postgres/,
    );
  });

  it("rejects a short auth secret", () => {
    expect(() => parseEnv({ ...valid, BETTER_AUTH_SECRET: "too-short" })).toThrow(
      /BETTER_AUTH_SECRET must be at least 32 characters/,
    );
  });

  it("treats OPENAI_API_KEY as optional, and blank as unset", () => {
    expect(parseEnv(valid).OPENAI_API_KEY).toBeUndefined();
    expect(parseEnv({ ...valid, OPENAI_API_KEY: "" }).OPENAI_API_KEY).toBeUndefined();
    expect(parseEnv({ ...valid, OPENAI_API_KEY: "sk-test" }).OPENAI_API_KEY).toBe("sk-test");
  });

  it("treats CRON_SECRET as optional, but rejects a short one", () => {
    expect(parseEnv({ ...valid, CRON_SECRET: "" }).CRON_SECRET).toBeUndefined();
    expect(parseEnv({ ...valid, CRON_SECRET: "x".repeat(16) }).CRON_SECRET).toBe("x".repeat(16));
    expect(() => parseEnv({ ...valid, CRON_SECRET: "short" })).toThrow(
      /CRON_SECRET must be at least 16 characters/,
    );
  });

  it("lists every problem at once", () => {
    expect(() => parseEnv({ NODE_ENV: "staging" })).toThrow(/NODE_ENV[\s\S]*DATABASE_URL/);
  });
});

import { describe, expect, it } from "vitest";
import { parseEnv } from "./schema";

const valid = {
  NODE_ENV: "test",
  DATABASE_URL: "postgres://postgres:postgres@localhost:5432/ai_front_desk",
};

describe("parseEnv", () => {
  it("returns typed values for a valid environment", () => {
    expect(parseEnv(valid)).toEqual(valid);
  });

  it("defaults NODE_ENV to development", () => {
    expect(parseEnv({ DATABASE_URL: valid.DATABASE_URL }).NODE_ENV).toBe("development");
  });

  it("accepts the postgresql:// scheme too", () => {
    const url = "postgresql://user:pw@db.example.com/app";
    expect(parseEnv({ DATABASE_URL: url }).DATABASE_URL).toBe(url);
  });

  it("reports a missing variable by name", () => {
    expect(() => parseEnv({})).toThrow(/DATABASE_URL is required/);
  });

  it("rejects a non-postgres URL", () => {
    expect(() => parseEnv({ DATABASE_URL: "https://example.com" })).toThrow(
      /DATABASE_URL must be a postgres/,
    );
  });

  it("lists every problem at once", () => {
    expect(() => parseEnv({ NODE_ENV: "staging" })).toThrow(/NODE_ENV[\s\S]*DATABASE_URL/);
  });
});

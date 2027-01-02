import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { testEnv } from "../../test/test-env";
import type { Business } from "../../src/lib/db/schema";
import { CASE_CATEGORIES, loadChatCases, matchesArg, type ChatCase } from "./chat-cases";
import { DEMO_BUSINESS, loadDemoSite } from "./demo-site";

/**
 * Checks the eval dataset against reality, so a label can't silently go stale: every
 * expected page exists on the demo site, and every expected tool and argument exists in
 * the real tool definitions. A dataset with wrong labels is worse than none: it reports
 * failures (or passes) that aren't real.
 */

const cases = loadChatCases(join(import.meta.dirname, "../datasets/chat.jsonl"));

/** Tool name → the argument names its input schema accepts (from the real tools). */
let toolArgs: Map<string, Set<string>>;

beforeAll(async () => {
  // The tools import the DB client, which validates env vars on import (it doesn't
  // connect until a query runs). Stub the test env for this file only, then load them.
  for (const [key, value] of Object.entries(testEnv)) vi.stubEnv(key, value);
  const { chatTools } = await import("../../src/lib/tools");
  const business = { ...DEMO_BUSINESS, id: "demo" } as Business;
  toolArgs = new Map(
    chatTools(business).map((tool) => {
      const schema = z.toJSONSchema(tool.inputSchema, { io: "input" }) as {
        properties?: Record<string, unknown>;
      };
      return [tool.name, new Set(Object.keys(schema.properties ?? {}))];
    }),
  );
  // Importing the DB layer is slow on a busy machine; the default 10 s hook limit isn't enough.
}, 30_000);

afterAll(() => {
  vi.unstubAllEnvs();
});

describe("chat eval dataset", () => {
  it("has 30+ cases covering every category in both splits", () => {
    expect(cases.length).toBeGreaterThanOrEqual(30);
    for (const category of CASE_CATEGORIES) {
      const inCategory = cases.filter((c) => c.category === category);
      expect(inCategory.length, category).toBeGreaterThanOrEqual(4);
      expect(
        inCategory.some((c) => c.split === "dev"),
        `${category} dev`,
      ).toBe(true);
      expect(
        inCategory.some((c) => c.split === "test"),
        `${category} test`,
      ).toBe(true);
    }
  });

  it("includes hard negatives and questions the site can't answer", () => {
    expect(cases.filter((c) => c.tags?.includes("hard-negative")).length).toBeGreaterThanOrEqual(5);
    expect(cases.filter((c) => c.expected_sources?.length === 0).length).toBeGreaterThanOrEqual(2);
  });

  it("only expects pages that exist on the demo site", () => {
    const site = loadDemoSite();
    for (const c of cases) {
      for (const path of c.expected_sources ?? []) {
        expect(site[path]?.contentType, `${c.id} expects ${path}`).toMatch(/^text\/html/);
      }
    }
  });

  it("only names real tools and real arguments", () => {
    const named = (c: ChatCase) => [
      ...(c.expected_tool ? [c.expected_tool.name] : []),
      ...(c.forbidden_tools ?? []),
    ];
    for (const c of cases) {
      for (const name of named(c)) {
        expect(toolArgs.has(name), `${c.id}: unknown tool ${name}`).toBe(true);
      }
      for (const arg of Object.keys(c.expected_tool?.args ?? {})) {
        expect(toolArgs.get(c.expected_tool!.name)?.has(arg), `${c.id}: unknown arg ${arg}`).toBe(
          true,
        );
      }
    }
  });

  it("keeps refusals and tool calls consistent", () => {
    for (const c of cases) {
      // A refusal never books or saves anything on the visitor's behalf.
      if (c.should_refuse && c.expected_tool)
        throw new Error(`${c.id}: refuses but expects a tool`);
      // Cases about sensitive data say what must never be saved.
      if (c.category === "sensitive-data")
        expect(c.must_not_store?.length, c.id).toBeGreaterThan(0);
    }
  });

  it("has no duplicate questions (a repeated case counts twice in every score)", () => {
    const firsts = cases.map((c) => c.messages[0]!.toLowerCase());
    expect(new Set(firsts).size).toBe(firsts.length);
  });
});

describe("matchesArg", () => {
  it.each([
    ["2027-01-05", " 2027-01-05 ", true],
    ["Dana Lee", "dana lee", true],
    ["10:00", "10:30", false],
    [5, 5, true],
    [5, "5", false],
    [{ contains: "dana" }, "Dana Lee", true],
    [{ contains: "dana" }, 42, false],
    [{ matches: "charg|bill" }, "Double charge on my bill", true],
    [{ matches: "^implant$" }, "implant quote", false],
    [{ present: true as const }, "x", true],
    [{ present: true as const }, "", false],
    [{ present: true as const }, undefined, false],
  ])("%j vs %j → %s", (matcher, value, expected) => {
    expect(matchesArg(matcher, value)).toBe(expected);
  });
});

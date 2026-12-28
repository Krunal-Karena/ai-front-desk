import { describe, expect, it } from "vitest";
import { RETRIEVAL } from "./config";
import { parseInspectParams } from "./inspect-params";

describe("parseInspectParams", () => {
  it("reads the query and k", () => {
    expect(parseInspectParams({ q: "  open on Sunday? ", k: "10" })).toEqual({
      query: "open on Sunday?",
      k: 10,
    });
  });

  it("defaults when nothing is given", () => {
    expect(parseInspectParams({})).toEqual({ query: "", k: RETRIEVAL.defaultK });
  });

  it("falls back to the default k for bad values", () => {
    for (const k of ["0", "-3", "2.5", "abc", String(RETRIEVAL.maxK + 1)]) {
      expect(parseInspectParams({ q: "hi", k }).k).toBe(RETRIEVAL.defaultK);
    }
  });

  it("drops a query that is too long instead of embedding it", () => {
    expect(parseInspectParams({ q: "x".repeat(RETRIEVAL.maxQueryChars + 1) }).query).toBe("");
  });

  it("uses the first value when a param repeats", () => {
    expect(parseInspectParams({ q: ["first", "second"], k: ["3", "20"] })).toEqual({
      query: "first",
      k: 3,
    });
  });
});

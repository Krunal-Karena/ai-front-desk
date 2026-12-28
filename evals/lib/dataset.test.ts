import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadRetrievalCases } from "./dataset";
import { loadDemoSite } from "./demo-site";

const DATASET = join(import.meta.dirname, "../datasets/retrieval.jsonl");

describe("retrieval dataset", () => {
  const cases = loadRetrievalCases(DATASET);
  const site = loadDemoSite();

  it("has answerable and unanswerable questions", () => {
    expect(cases.filter((c) => c.expected.length > 0).length).toBeGreaterThanOrEqual(15);
    expect(cases.filter((c) => c.expected.length === 0).length).toBeGreaterThanOrEqual(3);
  });

  it("only expects pages that exist on the demo site", () => {
    for (const c of cases) {
      for (const path of c.expected) {
        expect(site[path]?.contentType, `${c.id} expects ${path}`).toMatch(/^text\/html/);
      }
    }
  });
});

describe("loadDemoSite", () => {
  it("maps files to URL paths", () => {
    const site = loadDemoSite();
    expect(Object.keys(site)).toEqual(
      expect.arrayContaining(["/", "/services", "/services/kids", "/robots.txt", "/sitemap.xml"]),
    );
    expect(site["/sitemap.xml"]?.contentType).toBe("application/xml");
  });
});

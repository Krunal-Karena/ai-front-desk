import { describe, expect, it } from "vitest";
import { parseSitemap } from "./sitemap";

describe("parseSitemap", () => {
  it("reads page URLs from a urlset", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>https://site.example/</loc><lastmod>2026-01-01</lastmod></url>
        <url><loc> https://site.example/services </loc></url>
      </urlset>`;
    expect(parseSitemap(xml)).toEqual({
      kind: "urlset",
      locs: ["https://site.example/", "https://site.example/services"],
    });
  });

  it("recognises a sitemap index", () => {
    const xml = `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <sitemap><loc>https://site.example/pages.xml</loc></sitemap>
      </sitemapindex>`;
    expect(parseSitemap(xml)).toEqual({ kind: "index", locs: ["https://site.example/pages.xml"] });
  });

  it("decodes entities and CDATA", () => {
    const xml = `<urlset>
        <url><loc>https://site.example/?a=1&amp;b=2</loc></url>
        <url><loc><![CDATA[https://site.example/?c=3&d=4]]></loc></url>
      </urlset>`;
    expect(parseSitemap(xml).locs).toEqual([
      "https://site.example/?a=1&b=2",
      "https://site.example/?c=3&d=4",
    ]);
  });

  it("handles namespace prefixes", () => {
    const xml = `<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
        <sm:url><sm:loc>https://site.example/a</sm:loc></sm:url></sm:urlset>`;
    expect(parseSitemap(xml)).toEqual({ kind: "urlset", locs: ["https://site.example/a"] });
  });

  it("returns nothing useful for non-sitemaps", () => {
    expect(parseSitemap("<html><body>Not found</body></html>")).toEqual({
      kind: "unknown",
      locs: [],
    });
  });
});

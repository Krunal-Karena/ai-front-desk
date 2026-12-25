import { describe, expect, it } from "vitest";
import { isCrawlablePath, isSameSite, normalizeCrawlUrl, robotsPath, siteKey } from "./urls";

describe("normalizeCrawlUrl", () => {
  it("drops the fragment and tracking parameters, and sorts the rest", () => {
    expect(normalizeCrawlUrl("https://site.example/services#prices")).toBe(
      "https://site.example/services",
    );
    expect(normalizeCrawlUrl("https://site.example/a?utm_source=x&gclid=1&fbclid=2")).toBe(
      "https://site.example/a",
    );
    expect(normalizeCrawlUrl("https://site.example/a?b=2&utm_medium=email&a=1")).toBe(
      "https://site.example/a?a=1&b=2",
    );
  });

  it("resolves relative links and lowercases the host", () => {
    expect(normalizeCrawlUrl("../about", "https://Site.Example/blog/post")).toBe(
      "https://site.example/about",
    );
  });

  it("rejects non-web links", () => {
    for (const href of [
      "mailto:a@b.example",
      "tel:+15550100",
      "javascript:void(0)",
      "ftp://site.example/x",
    ]) {
      expect(normalizeCrawlUrl(href, "https://site.example/")).toBeNull();
    }
    expect(normalizeCrawlUrl("http://[bad")).toBeNull();
  });
});

describe("site rules", () => {
  it("treats www and the bare domain as one site, but not other subdomains", () => {
    const key = siteKey("https://www.maple-dental.example/");
    expect(key).toBe("maple-dental.example");
    expect(isSameSite("http://maple-dental.example/about", key)).toBe(true);
    expect(isSameSite("https://shop.maple-dental.example/", key)).toBe(false);
    expect(isSameSite("https://maple-dental.example.evil.example/", key)).toBe(false);
  });

  it("skips files and session pages", () => {
    expect(isCrawlablePath("https://site.example/services")).toBe(true);
    expect(isCrawlablePath("https://site.example/blog/2026/hello.html")).toBe(true);
    expect(isCrawlablePath("https://site.example/files/menu.PDF")).toBe(false);
    expect(isCrawlablePath("https://site.example/img/logo.png")).toBe(false);
    expect(isCrawlablePath("https://site.example/cart")).toBe(false);
    expect(isCrawlablePath("https://site.example/wp-admin/edit.php")).toBe(false);
    expect(isCrawlablePath("https://site.example/cartography")).toBe(true);
  });

  it("matches robots rules against path plus query", () => {
    expect(robotsPath("https://site.example/book?day=mon")).toBe("/book?day=mon");
  });
});

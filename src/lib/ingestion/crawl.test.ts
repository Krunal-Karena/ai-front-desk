import { describe, expect, it } from "vitest";
import {
  DENTAL_SITE,
  SITE_ORIGIN,
  type FixtureResponse,
} from "../../../test/fixtures/sites/dental-site";
import { fixtureFetch } from "../../../test/fixtures/sites/fixture-fetch";
import {
  CRAWL_LIMITS,
  crawlNext,
  crawlSite,
  startCrawl,
  type CrawlDeps,
  type CrawlLimits,
} from "./crawl";

function setup(
  site: Record<string, FixtureResponse> = DENTAL_SITE,
  limits: Partial<CrawlLimits> = {},
) {
  const { fetch, calls } = fixtureFetch(SITE_ORIGIN, site);
  const sleeps: number[] = [];
  const deps: CrawlDeps = {
    fetch,
    sleep: async (ms) => void sleeps.push(ms),
    limits: { ...CRAWL_LIMITS, ...limits },
  };
  return { deps, calls, sleeps };
}

describe("crawlSite on the fixture site", () => {
  it("finds the site's content pages with clean text", async () => {
    const { deps } = setup();
    const { pages } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    const urls = pages.map((page) => page.url);

    expect(urls).toEqual(
      expect.arrayContaining([
        `${SITE_ORIGIN}/`,
        `${SITE_ORIGIN}/services`,
        `${SITE_ORIGIN}/about`,
        `${SITE_ORIGIN}/contact`,
        `${SITE_ORIGIN}/blog/`,
        `${SITE_ORIGIN}/blog/flossing`,
        `${SITE_ORIGIN}/privacy`,
      ]),
    );
    expect(new Set(urls).size).toBe(urls.length); // no page twice
    const services = pages.find((page) => page.url === `${SITE_ORIGIN}/services`);
    expect(services?.text).toContain("## Prices");
    expect(services?.text).not.toContain("We use cookies");
  });

  it("starts with the start page, then sitemap pages, then deeper links (BFS)", async () => {
    const { deps } = setup();
    const { pages } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    expect(pages[0]?.url).toBe(`${SITE_ORIGIN}/`);
    expect(pages.at(-1)?.url).toBe(`${SITE_ORIGIN}/blog/flossing`); // only reachable via /blog/
    expect(pages.at(-1)?.depth).toBe(2);
  });

  it("respects robots.txt, noindex, and never leaves the site", async () => {
    const { deps, calls } = setup();
    const { pages, skipped } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    const urls = pages.map((page) => page.url);

    expect(urls).not.toContain(`${SITE_ORIGIN}/private/staff`);
    expect(calls).not.toContain(`${SITE_ORIGIN}/private/staff`); // not even fetched
    expect(skipped).toContainEqual({
      url: `${SITE_ORIGIN}/private/staff`,
      reason: "blocked by robots.txt",
    });

    expect(urls).not.toContain(`${SITE_ORIGIN}/draft`);
    expect(skipped.find((s) => s.url === `${SITE_ORIGIN}/draft`)?.reason).toContain("noindex");

    expect(calls.every((url) => url.startsWith(SITE_ORIGIN))).toBe(true);
  });

  it("doesn't fetch files, tracking-param duplicates or redirect duplicates", async () => {
    const { deps, calls } = setup();
    const { pages, skipped } = await crawlSite(`${SITE_ORIGIN}/`, deps);

    expect(calls.some((url) => url.endsWith(".pdf"))).toBe(false);
    expect(calls.some((url) => url.includes("utm_source"))).toBe(false);
    expect(calls.filter((url) => url === `${SITE_ORIGIN}/services`)).toHaveLength(1 + 1); // direct + /old-services hop
    expect(pages.filter((page) => page.url === `${SITE_ORIGIN}/services`)).toHaveLength(1);
    expect(skipped).toContainEqual({
      url: `${SITE_ORIGIN}/old-services`,
      reason: `duplicate: redirects to ${SITE_ORIGIN}/services`,
    });
  });

  it("waits between requests, using the site's Crawl-delay when it's longer", async () => {
    const plain = setup();
    await crawlSite(`${SITE_ORIGIN}/`, plain.deps);
    expect(plain.sleeps.length).toBeGreaterThan(0);
    expect(new Set(plain.sleeps)).toEqual(new Set([CRAWL_LIMITS.delayMs]));

    const slowSite = {
      ...DENTAL_SITE,
      "/robots.txt": {
        status: 200,
        contentType: "text/plain",
        body: "User-agent: *\nCrawl-delay: 60",
      },
    };
    const slow = setup(slowSite);
    await crawlSite(`${SITE_ORIGIN}/`, slow.deps);
    expect(new Set(slow.sleeps)).toEqual(new Set([CRAWL_LIMITS.maxDelayMs])); // capped
  });
});

describe("limits", () => {
  it("stops at maxPages", async () => {
    const { deps } = setup(DENTAL_SITE, { maxPages: 3 });
    const { pages } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    expect(pages).toHaveLength(3);
  });

  it("doesn't follow links past maxDepth", async () => {
    const noSitemap = { ...DENTAL_SITE };
    delete noSitemap["/sitemap.xml"];
    const { deps } = setup(noSitemap, { maxDepth: 1 });
    const { pages } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    expect(pages.map((page) => page.url)).not.toContain(`${SITE_ORIGIN}/blog/flossing`);
    expect(pages.map((page) => page.url)).toContain(`${SITE_ORIGIN}/blog/`);
  });
});

describe("robots.txt edge cases (RFC 9309)", () => {
  it("crawls everything when robots.txt is missing", async () => {
    const site = { ...DENTAL_SITE };
    delete site["/robots.txt"];
    const { deps } = setup(site);
    const { pages } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    expect(pages.map((page) => page.url)).toContain(`${SITE_ORIGIN}/services`);
  });

  it("crawls nothing when robots.txt has a server error, and says why", async () => {
    const site = {
      ...DENTAL_SITE,
      "/robots.txt": { status: 503, contentType: "text/plain", body: "" },
    };
    const { deps, calls } = setup(site);
    const { pages, skipped } = await crawlSite(`${SITE_ORIGIN}/`, deps);
    expect(pages).toEqual([]);
    expect(skipped[0]?.reason).toContain("robots.txt couldn't be read (HTTP 503)");
    expect(calls.filter((url) => !url.endsWith(".xml") && !url.endsWith("robots.txt"))).toEqual([]);
  });
});

describe("resumable state", () => {
  it("survives a JSON round trip between steps, like a job saved to the database", async () => {
    const { deps } = setup();
    let state = await startCrawl(`${SITE_ORIGIN}/`, deps);
    const urls: string[] = [];
    for (;;) {
      state = JSON.parse(JSON.stringify(state)); // what 2.4 will do between serverless calls
      const step = await crawlNext(state, deps);
      if (!step) break;
      if (step.kind === "page") urls.push(step.page.url);
    }
    const oneShot = await crawlSite(`${SITE_ORIGIN}/`, setup().deps);
    expect(urls).toEqual(oneShot.pages.map((page) => page.url));
  });
});

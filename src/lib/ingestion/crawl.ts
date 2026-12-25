import "server-only";
import { MIN_TEXT_CHARS } from "@/lib/sources/input";
import { extractHtml } from "./extract-html";
import {
  ALLOW_ALL,
  DISALLOW_ALL,
  crawlDelayMs,
  isAllowedByRobots,
  parseRobots,
  type Robots,
} from "./robots";
import { safeFetch, type SafeFetch } from "./safe-fetch";
import { parseSitemap } from "./sitemap";
import { isCrawlablePath, isSameSite, normalizeCrawlUrl, robotsPath, siteKey } from "./urls";

/**
 * Breadth-first crawl of one website.
 *
 * BFS = visit pages in order of distance from the start: home page first, then everything
 * it links to, then their links, and so on. With a page cap, that keeps the most central
 * pages (services, prices, contact) and leaves deep archives (blog page 14) for last.
 *
 * The crawl is split into `startCrawl` (robots.txt + sitemap → first queue) and
 * `crawlNext` (one page). Its state is plain JSON, so the ingestion job (2.4) can process
 * a few pages per serverless call, save the state, and continue in the next call.
 */

export type CrawlLimits = {
  maxPages: number;
  maxDepth: number;
  delayMs: number;
  maxDelayMs: number;
  maxSitemaps: number;
  maxFetches: number;
};

export const CRAWL_LIMITS: Readonly<CrawlLimits> = {
  maxPages: 50,
  /** Link hops from the start page; sitemap pages count as depth 1. */
  maxDepth: 4,
  /** Pause between requests to the same site, so we never hammer a small business's host. */
  delayMs: 500,
  /** A site's Crawl-delay is honoured up to this much; beyond it, the crawl would take ages. */
  maxDelayMs: 5_000,
  maxSitemaps: 5,
  /** Fetch attempts (including skipped pages), so a site of broken links still ends. */
  maxFetches: 100,
};

const HTML_TYPES = ["text/html", "application/xhtml+xml"] as const;
const SITEMAP_TYPES = ["application/xml", "text/xml", "text/plain"] as const;

export type CrawlState = {
  startUrl: string;
  site: string;
  robots: Robots;
  /** Set when robots.txt couldn't be read; the site is then treated as off-limits (RFC 9309). */
  robotsError: string | null;
  delayMs: number;
  queue: Array<{ url: string; depth: number }>;
  /** Every URL ever queued or fetched, normalized: nothing is fetched twice. */
  seen: string[];
  pagesFound: number;
  fetches: number;
};

export type CrawledPage = {
  url: string;
  title: string;
  text: string;
  depth: number;
  method: "readability" | "fallback";
};

export type CrawlStep =
  { kind: "page"; page: CrawledPage } | { kind: "skipped"; url: string; reason: string };

export type CrawlDeps = {
  fetch: SafeFetch;
  sleep: (ms: number) => Promise<void>;
  limits: CrawlLimits;
};

const defaultDeps: CrawlDeps = {
  fetch: safeFetch,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  limits: CRAWL_LIMITS,
};

/** Reads robots.txt and the sitemap, and queues the first pages. */
export async function startCrawl(
  startUrl: string,
  deps: CrawlDeps = defaultDeps,
): Promise<CrawlState> {
  const start = normalizeCrawlUrl(startUrl);
  if (!start) throw new Error(`Not a crawlable URL: ${startUrl}`);
  const { origin } = new URL(start);
  const { robots, error: robotsError } = await fetchRobots(origin, deps.fetch);

  const siteDelay = crawlDelayMs(robots);
  const state: CrawlState = {
    startUrl: start,
    site: siteKey(start),
    robots,
    robotsError,
    delayMs: Math.max(deps.limits.delayMs, Math.min(siteDelay ?? 0, deps.limits.maxDelayMs)),
    queue: [{ url: start, depth: 0 }],
    seen: [start],
    pagesFound: 0,
    fetches: 0,
  };

  const sitemapUrls = robots.sitemaps.length ? robots.sitemaps : [`${origin}/sitemap.xml`];
  for (const url of await readSitemaps(sitemapUrls, deps)) {
    enqueue(state, url, 1);
  }
  return state;
}

/** True while there's work left and we're under the limits. */
export function hasMore(state: CrawlState, limits: CrawlLimits = CRAWL_LIMITS): boolean {
  return (
    state.queue.length > 0 &&
    state.pagesFound < limits.maxPages &&
    state.fetches < limits.maxFetches
  );
}

/** Fetches and extracts the next queued page. Mutates `state`. */
export async function crawlNext(
  state: CrawlState,
  deps: CrawlDeps = defaultDeps,
): Promise<CrawlStep | null> {
  if (!hasMore(state, deps.limits)) return null;
  const next = state.queue.shift();
  if (!next) return null;
  const skip = (reason: string): CrawlStep => ({ kind: "skipped", url: next.url, reason });

  if (!isAllowedByRobots(state.robots, robotsPath(next.url))) {
    return skip(
      state.robotsError
        ? `robots.txt couldn't be read (${state.robotsError}), so the site is treated as off-limits`
        : "blocked by robots.txt",
    );
  }

  if (state.fetches > 0) await deps.sleep(state.delayMs);
  state.fetches++;
  const response = await deps.fetch(next.url, { accept: HTML_TYPES });
  if (!response.ok) return skip(response.message);

  // Redirects can lead elsewhere: judge the page by where we ended up.
  const finalUrl = normalizeCrawlUrl(response.url) ?? next.url;
  if (!isSameSite(finalUrl, state.site)) return skip(`redirected to another site (${finalUrl})`);
  if (finalUrl !== next.url) {
    if (state.seen.includes(finalUrl)) return skip(`duplicate: redirects to ${finalUrl}`);
    state.seen.push(finalUrl);
  }

  const extracted = extractHtml(response.body, finalUrl);

  // Queue this page's links before deciding whether to keep its text:
  // a "noindex" page can still link to pages we want.
  if (!extracted.nofollow && next.depth < deps.limits.maxDepth) {
    for (const link of extracted.links) enqueue(state, link, next.depth + 1);
  }

  if (extracted.noindex) return skip("page asks not to be indexed (noindex)");

  let pageUrl = finalUrl;
  const canonical = extracted.canonicalUrl && normalizeCrawlUrl(extracted.canonicalUrl);
  if (canonical && canonical !== finalUrl && isSameSite(canonical, state.site)) {
    if (state.seen.includes(canonical)) return skip(`duplicate of ${canonical} (canonical)`);
    state.seen.push(canonical); // its content is this page; no need to fetch it again
    pageUrl = canonical;
  }

  if (extracted.text.length < MIN_TEXT_CHARS) return skip("no readable text on the page");

  state.pagesFound++;
  return {
    kind: "page",
    page: {
      url: pageUrl,
      title: extracted.title,
      text: extracted.text,
      depth: next.depth,
      method: extracted.method,
    },
  };
}

/** Runs a whole crawl in one go. For tests and local scripts; jobs (2.4) step instead. */
export async function crawlSite(
  startUrl: string,
  deps: CrawlDeps = defaultDeps,
): Promise<{ pages: CrawledPage[]; skipped: Array<{ url: string; reason: string }> }> {
  const state = await startCrawl(startUrl, deps);
  const pages: CrawledPage[] = [];
  const skipped: Array<{ url: string; reason: string }> = [];
  for (let step = await crawlNext(state, deps); step; step = await crawlNext(state, deps)) {
    if (step.kind === "page") pages.push(step.page);
    else skipped.push({ url: step.url, reason: step.reason });
  }
  return { pages, skipped };
}

function enqueue(state: CrawlState, href: string, depth: number): void {
  const url = normalizeCrawlUrl(href);
  if (!url || state.seen.includes(url)) return;
  if (!isSameSite(url, state.site) || !isCrawlablePath(url)) return;
  state.seen.push(url);
  state.queue.push({ url, depth });
}

/**
 * RFC 9309: robots.txt missing (4xx) → everything allowed; server error or unreachable →
 * assume everything is disallowed, because we can't know what the owner wants.
 */
async function fetchRobots(
  origin: string,
  fetch: SafeFetch,
): Promise<{ robots: Robots; error: string | null }> {
  const response = await fetch(`${origin}/robots.txt`, {
    accept: ["text/plain"],
    maxBytes: 500 * 1024,
  });
  if (response.ok) return { robots: parseRobots(response.body), error: null };
  const clientError = response.status && response.status >= 400 && response.status < 500;
  // An HTML "not found" page served with status 200 also means "no robots.txt".
  if (clientError || response.reason === "wrong_content_type")
    return { robots: ALLOW_ALL, error: null };
  return { robots: DISALLOW_ALL, error: response.message };
}

/** Page URLs from the sitemap(s), following sitemap indexes up to `maxSitemaps` files. */
async function readSitemaps(urls: string[], deps: CrawlDeps): Promise<string[]> {
  const toRead = [...urls];
  const pages: string[] = [];
  for (let read = 0; toRead.length && read < deps.limits.maxSitemaps; read++) {
    const url = toRead.shift();
    if (!url) break;
    const response = await deps.fetch(url, { accept: SITEMAP_TYPES });
    if (!response.ok) continue; // no sitemap is normal: we'll follow links instead
    const sitemap = parseSitemap(response.body);
    if (sitemap.kind === "index") toRead.push(...sitemap.locs);
    else pages.push(...sitemap.locs);
  }
  return pages;
}

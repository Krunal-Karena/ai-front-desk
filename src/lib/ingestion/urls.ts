/**
 * URL rules for the crawler. The same page can be linked in many spellings
 * ("/services", "/services#prices", "/services?utm_source=mail"), so every URL is reduced
 * to one canonical form before we compare it with the set of pages already seen.
 */

/** Query parameters that only track marketing clicks; they never change the page. */
const TRACKING_PARAMS =
  /^(?:utm_\w+|gclid|gbraid|wbraid|fbclid|msclkid|mc_cid|mc_eid|_ga|_gl|yclid)$/i;

/** File types that aren't web pages. (PDFs can be uploaded as files instead.) */
const NON_HTML_EXTENSIONS = new Set([
  "pdf",
  "jpg",
  "jpeg",
  "png",
  "gif",
  "webp",
  "avif",
  "svg",
  "ico",
  "bmp",
  "tif",
  "tiff",
  "css",
  "js",
  "mjs",
  "json",
  "xml",
  "rss",
  "atom",
  "txt",
  "csv",
  "ics",
  "zip",
  "gz",
  "rar",
  "7z",
  "dmg",
  "exe",
  "mp3",
  "mp4",
  "m4a",
  "mov",
  "avi",
  "webm",
  "wav",
  "ogg",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "odt",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
]);

/** Pages with nothing a customer would ask about, or that depend on a session. */
const LOW_VALUE_PATH =
  /\/(?:wp-admin|wp-login\.php|wp-json|login|logout|sign-?in|cart|checkout|my-account|account)(?:\/|$)/i;

/** Canonical form: http(s) only, no #fragment, no tracking params, remaining params sorted. */
export function normalizeCrawlUrl(href: string, base?: string): string | null {
  let url: URL;
  try {
    url = new URL(href, base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  for (const name of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.test(name)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return url.href.replace(/\?$/, ""); // "page?" → "page" once every param is gone
}

/** "www.site.com" and "site.com" are one site; other subdomains are not. */
export function siteKey(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

export function isSameSite(url: string, key: string): boolean {
  return siteKey(url) === key;
}

/** Worth fetching as a page? Skips files by extension and low-value session pages. */
export function isCrawlablePath(url: string): boolean {
  const { pathname } = new URL(url);
  const extension = /\.([a-z0-9]+)$/i.exec(pathname)?.[1]?.toLowerCase();
  if (extension && NON_HTML_EXTENSIONS.has(extension)) return false;
  return !LOW_VALUE_PATH.test(pathname);
}

/** What robots.txt rules are matched against: path plus query. */
export function robotsPath(url: string): string {
  const { pathname, search } = new URL(url);
  return pathname + search;
}

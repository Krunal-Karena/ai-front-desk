import "server-only";
import { Readability } from "@mozilla/readability";
import { JSDOM, VirtualConsole } from "jsdom";
import { normalizeText } from "@/lib/sources/text";

/**
 * HTML page → the text a customer would actually read, with its headings.
 *
 * A raw page is mostly chrome: menus, cookie banners, footers, scripts. If that went into
 * the index, every page would "match" questions about the menu, and the chunks that carry
 * real answers would be diluted. So we keep the main content only.
 *
 * Readability (the engine behind Firefox Reader View) scores blocks of the page by how
 * much prose they hold (text length, commas, paragraph count, class names like "content"
 * vs "sidebar") and keeps the best-scoring container. It's built for articles, so short
 * pages (Contact, Hours) can come back empty; for those we fall back to the whole <body>
 * minus obvious chrome.
 *
 * Output text marks headings as "## Heading" so the chunker (2.2) can split by section and
 * record each chunk's heading path for citations.
 */

export type ExtractedPage = {
  title: string;
  /** Main content, normalized, headings as "#"-prefixed lines. */
  text: string;
  /** Absolute http(s) links found anywhere on the page, for the crawler to follow. */
  links: string[];
  /** <link rel="canonical">, absolute, if present. */
  canonicalUrl: string | null;
  /** <meta name="robots" content="noindex">: the owner asked for this page not to be indexed. */
  noindex: boolean;
  /** <meta name="robots" content="nofollow">: don't follow this page's links. */
  nofollow: boolean;
  /** Which extractor produced `text`, kept for debugging extraction quality. */
  method: "readability" | "fallback";
};

/** Below this, Readability probably picked a fragment; try the fallback too. */
const MIN_READABILITY_CHARS = 200;

/** Never content on any page: removed before Readability runs. */
const NOISE_SELECTORS = [
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "iframe",
  "[role=dialog]", // cookie banners, popups, modals
  "[role=alertdialog]",
  "[aria-modal=true]",
  "[aria-hidden=true]",
  "[hidden]",
].join(",");

/** Cookie/consent banners that don't use a dialog role, recognised by id or class. */
const CONSENT_PATTERN =
  /\b(?:cookie|gdpr)[-_]?(?:banner|consent|notice|bar|popup|modal)\b|\bconsent[-_]?(?:banner|manager|popup)\b/i;

/** Site chrome: removed too in the fallback path, where Readability hasn't picked a container. */
const CHROME_SELECTORS = [
  "form",
  "nav",
  "header",
  "footer",
  "aside",
  "[role=navigation]",
  "[role=banner]",
  "[role=contentinfo]",
].join(",");

export function extractHtml(html: string, pageUrl: string): ExtractedPage {
  // jsdom doesn't run the page's scripts or load images/CSS unless told to: safe for
  // untrusted HTML. A silent VirtualConsole drops its CSS-parse warnings.
  const dom = new JSDOM(html, { url: pageUrl, virtualConsole: new VirtualConsole() });
  const document = dom.window.document;

  // Read everything we need from the full page first: Readability changes the DOM.
  const robotsMeta = Array.from(document.querySelectorAll('meta[name="robots" i]'))
    .map((meta) => meta.getAttribute("content")?.toLowerCase() ?? "")
    .join(",");
  const links = collectLinks(document);
  const canonicalHref = document.querySelector('link[rel="canonical" i]')?.getAttribute("href");
  const canonicalUrl = canonicalHref ? absoluteHttpUrl(canonicalHref, pageUrl) : null;
  const fallbackTitle =
    document.title.trim() || document.querySelector("h1")?.textContent?.trim() || pageUrl;

  document.querySelectorAll(NOISE_SELECTORS).forEach((element) => element.remove());
  document.querySelectorAll("[id], [class]").forEach((element) => {
    const names = `${element.id} ${element.getAttribute("class") ?? ""}`;
    if (CONSENT_PATTERN.test(names)) element.remove();
  });
  const fallbackRoot = document.body?.cloneNode(true) ?? null;

  const article = new Readability<Node>(document, { serializer: (node) => node }).parse();
  const readabilityText = article?.content ? toText(article.content) : "";

  let text = readabilityText;
  let method: ExtractedPage["method"] = "readability";
  if (
    readabilityText.length < MIN_READABILITY_CHARS &&
    fallbackRoot instanceof dom.window.Element
  ) {
    fallbackRoot.querySelectorAll(CHROME_SELECTORS).forEach((element) => element.remove());
    const fallbackText = toText(fallbackRoot);
    if (fallbackText.length > readabilityText.length) {
      text = fallbackText;
      method = "fallback";
    }
  }

  dom.window.close();
  return {
    title: article?.title?.trim() || fallbackTitle,
    text,
    links,
    canonicalUrl,
    noindex: robotsMeta.includes("noindex") || robotsMeta.includes("none"),
    nofollow: robotsMeta.includes("nofollow") || robotsMeta.includes("none"),
    method,
  };
}

function collectLinks(document: Document): string[] {
  const base = document.baseURI;
  const seen = new Set<string>();
  for (const anchor of document.querySelectorAll("a[href]")) {
    const url = absoluteHttpUrl(anchor.getAttribute("href") ?? "", base);
    if (url) seen.add(url);
  }
  return [...seen];
}

function absoluteHttpUrl(href: string, base: string): string | null {
  try {
    const url = new URL(href, base);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "MAIN",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "UL",
]);
const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "BUTTON", "SELECT"]);

/**
 * DOM → plain text that keeps the structure the chunker needs:
 * headings become "## Title" lines, list items "- item", table rows "a | b | c".
 */
function toText(root: Node): string {
  const out: string[] = [];
  const block = () => out.push("\n\n");

  const walk = (node: Node, inPre = false) => {
    if (node.nodeType === 3 /* text */) {
      // Like a browser: line breaks in the HTML source are just spaces, except inside <pre>.
      const value = node.textContent ?? "";
      out.push(inPre ? value : value.replace(/\s+/g, " "));
      return;
    }
    if (node.nodeType !== 1 /* element */ && node.nodeType !== 11 /* fragment */) return;
    const element = node as Element;
    const tag = element.tagName ?? "";
    if (SKIP_TAGS.has(tag)) return;

    const heading = /^H([1-6])$/.exec(tag);
    if (heading?.[1]) {
      const title = (element.textContent ?? "").replace(/\s+/g, " ").trim();
      if (title) out.push(`\n\n${"#".repeat(Number(heading[1]))} ${title}\n\n`);
      return;
    }
    if (tag === "BR") return void out.push("\n");
    if (tag === "LI") out.push("\n- ");
    if (tag === "TR") out.push("\n");
    if (BLOCK_TAGS.has(tag)) block();

    const isCell = tag === "TD" || tag === "TH";
    const childInPre = inPre || tag === "PRE";
    element.childNodes.forEach((child) => walk(child, childInPre));
    if (isCell) out.push(" | ");
    if (BLOCK_TAGS.has(tag)) block();
  };

  walk(root);
  return normalizeText(
    out
      .join("")
      .replace(/ \| *(?=\n|$)/g, "") // drop the trailing separator after a row's last cell
      .replace(/^[ \t]*-[ \t]*$/gm, ""), // empty list items
  );
}

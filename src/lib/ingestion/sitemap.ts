/**
 * Reads a sitemap: an XML list of a site's pages that the owner wants found.
 * Two kinds exist:
 *   <urlset><url><loc>https://site/page</loc></url>…</urlset>          → pages
 *   <sitemapindex><sitemap><loc>https://site/s1.xml</loc></sitemap>…   → more sitemaps
 *
 * We only need the <loc> values, so a small extractor is enough; a full XML parser would
 * add a dependency and its own attack surface (entity expansion) for no benefit here.
 */

export type ParsedSitemap = { kind: "urlset" | "index" | "unknown"; locs: string[] };

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

export function parseSitemap(xml: string): ParsedSitemap {
  const kind = /<(?:\w+:)?sitemapindex[\s>]/i.test(xml)
    ? "index"
    : /<(?:\w+:)?urlset[\s>]/i.test(xml)
      ? "urlset"
      : "unknown";

  const locs: string[] = [];
  for (const match of xml.matchAll(/<(?:\w+:)?loc>([\s\S]*?)<\/(?:\w+:)?loc>/gi)) {
    let value = (match[1] ?? "").trim();
    const cdata = /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(value);
    value =
      cdata?.[1]?.trim() ?? value.replace(/&(?:amp|lt|gt|quot|apos);/g, (e) => ENTITIES[e] ?? e);
    if (value) locs.push(value);
  }
  return { kind, locs };
}

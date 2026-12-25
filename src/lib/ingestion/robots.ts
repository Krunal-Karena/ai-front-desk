/**
 * A small robots.txt parser following RFC 9309 (the Robots Exclusion Protocol).
 *
 * robots.txt is a site's request to crawlers: "please don't fetch these paths". It's not
 * a security boundary, but a polite crawler obeys it, and a business owner may have hidden
 * pages (staff area, checkout) that shouldn't end up in the chatbot anyway.
 *
 * File shape: groups of `User-agent:` lines followed by `Allow:` / `Disallow:` rules.
 *   User-agent: *
 *   Disallow: /admin/
 *   Allow: /admin/help
 *   Sitemap: https://example.com/sitemap.xml
 */

export type RobotsRule = { allow: boolean; pattern: string };
type Group = { agents: string[]; rules: RobotsRule[]; crawlDelaySeconds?: number };

export type Robots = { groups: Group[]; sitemaps: string[] };

/** Our product token, matched against `User-agent:` lines. */
export const ROBOTS_AGENT = "aifrontdeskbot";

export const ALLOW_ALL: Robots = { groups: [], sitemaps: [] };
export const DISALLOW_ALL: Robots = {
  groups: [{ agents: ["*"], rules: [{ allow: false, pattern: "/" }] }],
  sitemaps: [],
};

export function parseRobots(text: string): Robots {
  const groups: Group[] = [];
  const sitemaps: string[] = [];
  let current: Group | null = null;
  let lastWasAgent = false;

  for (const rawLine of text.split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim(); // drop comments
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();

    if (key === "user-agent") {
      // Consecutive User-agent lines share one group; a new one after rules starts a new group.
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;

    if (key === "sitemap") {
      if (value) sitemaps.push(value); // Sitemap lines belong to no group
    } else if (!current) {
      continue; // rules before any User-agent line are ignored
    } else if (key === "allow" || key === "disallow") {
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
      // An empty "Disallow:" means "nothing is disallowed": no rule to add.
    } else if (key === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) current.crawlDelaySeconds = seconds;
    }
  }
  return { groups, sitemaps };
}

/**
 * The groups that apply to us: our own name if listed, otherwise `*`.
 * Names compare by product token, case-insensitively: "AIFrontDeskBot/1.0" is us, "Bot" isn't.
 */
function groupsFor(robots: Robots, agent: string): Group[] {
  const named = robots.groups.filter((group) =>
    group.agents.some((name) => name.split("/")[0]?.trim() === agent),
  );
  if (named.length) return named;
  return robots.groups.filter((group) => group.agents.includes("*"));
}

/**
 * Can we fetch `pathAndQuery` (e.g. "/menu?lang=en")?
 * The most specific (longest) matching rule wins; on a tie, Allow wins. No match → allowed.
 */
export function isAllowedByRobots(
  robots: Robots,
  pathAndQuery: string,
  agent: string = ROBOTS_AGENT,
): boolean {
  if (pathAndQuery === "/robots.txt") return true;
  let best: RobotsRule | null = null;
  for (const group of groupsFor(robots, agent)) {
    for (const rule of group.rules) {
      if (!matches(rule.pattern, pathAndQuery)) continue;
      const longer = !best || rule.pattern.length > best.pattern.length;
      const tieAllow = best && rule.pattern.length === best.pattern.length && rule.allow;
      if (longer || tieAllow) best = rule;
    }
  }
  return best?.allow ?? true;
}

/** Crawl-delay for us in milliseconds, if the site asks for one (not in the RFC, but common). */
export function crawlDelayMs(robots: Robots, agent: string = ROBOTS_AGENT): number | undefined {
  const delays = groupsFor(robots, agent)
    .map((group) => group.crawlDelaySeconds)
    .filter((delay) => delay !== undefined);
  return delays.length ? Math.max(...delays) * 1000 : undefined;
}

/**
 * Rule patterns are path prefixes with two special characters:
 * `*` matches any run of characters, and a trailing `$` means "ends here".
 */
function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const regex = body
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${regex}${anchored ? "$" : ""}`).test(path);
}

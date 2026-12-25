import { describe, expect, it } from "vitest";
import { ALLOW_ALL, DISALLOW_ALL, crawlDelayMs, isAllowedByRobots, parseRobots } from "./robots";

describe("parseRobots + isAllowedByRobots", () => {
  it("applies the * group when we're not named", () => {
    const robots = parseRobots(`
      User-agent: *
      Disallow: /admin/
    `);
    expect(isAllowedByRobots(robots, "/admin/users")).toBe(false);
    expect(isAllowedByRobots(robots, "/admin")).toBe(true); // prefix match: "/admin/" ≠ "/admin"
    expect(isAllowedByRobots(robots, "/services")).toBe(true);
  });

  it("uses our own group instead of * when we're named (case-insensitive)", () => {
    const robots = parseRobots(`
      User-agent: *
      Disallow: /

      User-agent: AIFrontDeskBot
      Disallow: /private
    `);
    expect(isAllowedByRobots(robots, "/services")).toBe(true);
    expect(isAllowedByRobots(robots, "/private/x")).toBe(false);
  });

  it("doesn't treat a different bot's name as ours", () => {
    const robots = parseRobots(`
      User-agent: Bot
      Disallow: /
    `);
    expect(isAllowedByRobots(robots, "/anything")).toBe(true);
  });

  it("lets consecutive User-agent lines share one group", () => {
    const robots = parseRobots(`
      User-agent: googlebot
      User-agent: aifrontdeskbot
      Disallow: /drafts
    `);
    expect(isAllowedByRobots(robots, "/drafts/1")).toBe(false);
  });

  it("picks the longest matching rule, and Allow on a tie", () => {
    const robots = parseRobots(`
      User-agent: *
      Disallow: /shop
      Allow: /shop/gift-cards
      Allow: /page
      Disallow: /page
    `);
    expect(isAllowedByRobots(robots, "/shop/cart")).toBe(false);
    expect(isAllowedByRobots(robots, "/shop/gift-cards/terms")).toBe(true);
    expect(isAllowedByRobots(robots, "/page")).toBe(true);
  });

  it("supports * wildcards and $ end anchors", () => {
    const robots = parseRobots(`
      User-agent: *
      Disallow: /*.pdf$
      Disallow: /*?session=
    `);
    expect(isAllowedByRobots(robots, "/menu.pdf")).toBe(false);
    expect(isAllowedByRobots(robots, "/menu.pdf?v=2")).toBe(true); // $ means it must end there
    expect(isAllowedByRobots(robots, "/book?session=abc")).toBe(false);
    expect(isAllowedByRobots(robots, "/book")).toBe(true);
  });

  it("treats regex characters in patterns literally", () => {
    const robots = parseRobots("User-agent: *\nDisallow: /a.b(c)");
    expect(isAllowedByRobots(robots, "/a.b(c)/d")).toBe(false);
    expect(isAllowedByRobots(robots, "/axb(c)")).toBe(true);
  });

  it("reads an empty Disallow as 'everything allowed' and ignores comments", () => {
    const robots = parseRobots(`
      # be nice
      User-agent: * # everyone
      Disallow:
    `);
    expect(isAllowedByRobots(robots, "/anything")).toBe(true);
  });

  it("always allows /robots.txt itself", () => {
    expect(isAllowedByRobots(DISALLOW_ALL, "/robots.txt")).toBe(true);
    expect(isAllowedByRobots(DISALLOW_ALL, "/")).toBe(false);
    expect(isAllowedByRobots(ALLOW_ALL, "/")).toBe(true);
  });

  it("collects Sitemap lines and crawl-delay", () => {
    const robots = parseRobots(`
      Sitemap: https://site.example/sitemap.xml
      User-agent: *
      Crawl-delay: 2
      Disallow: /tmp
    `);
    expect(robots.sitemaps).toEqual(["https://site.example/sitemap.xml"]);
    expect(crawlDelayMs(robots)).toBe(2000);
    expect(crawlDelayMs(ALLOW_ALL)).toBeUndefined();
  });

  it("handles Windows line endings and odd spacing", () => {
    const robots = parseRobots("User-Agent:*\r\nDISALLOW:   /x  \r\n");
    expect(isAllowedByRobots(robots, "/x/y")).toBe(false);
  });
});

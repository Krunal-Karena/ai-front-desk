import { describe, expect, it } from "vitest";
import { DENTAL_SITE, SITE_ORIGIN } from "../../../test/fixtures/sites/dental-site";
import { extractHtml } from "./extract-html";

function fixture(path: string) {
  const response = DENTAL_SITE[path];
  if (!response) throw new Error(`No fixture for ${path}`);
  return extractHtml(response.body, `${SITE_ORIGIN}${path}`);
}

describe("extractHtml", () => {
  it("keeps the main content with headings, lists and tables", () => {
    const page = fixture("/services");
    expect(page.method).toBe("readability");
    expect(page.title).toBe("Services | Maple Street Dental");
    expect(page.text).toContain("## Check-ups and cleaning");
    expect(page.text).toContain("### Payment plans");
    expect(page.text).toContain("- Adult check-up and cleaning");
    expect(page.text).toContain("Check-up and cleaning | $120");
    expect(page.text).toContain("interest-free payment plans over 6 or 12 months");
  });

  it("drops menus, cookie banners, footers, scripts and styles", () => {
    const page = fixture("/services");
    for (const chrome of [
      "About us",
      "We use cookies",
      "All rights reserved",
      "analytics",
      "position: fixed",
    ]) {
      expect(page.text).not.toContain(chrome);
    }
  });

  it("falls back to the cleaned body for short pages", () => {
    const page = fixture("/contact");
    expect(page.method).toBe("fallback");
    expect(page.text).toContain("# Contact");
    expect(page.text).toContain("123 Maple Street, Springfield");
    expect(page.text).toContain("(555) 010-2000");
    expect(page.text).not.toContain("We use cookies"); // role=dialog banner
    expect(page.text).not.toContain("All rights reserved");
  });

  it("removes cookie notices on every page, not just short ones", () => {
    for (const path of ["/", "/about", "/services", "/contact"]) {
      expect(fixture(path).text, path).not.toContain("We use cookies");
    }
    const page = extractHtml(
      `<body><div id="cookie-notice">This site uses cookies, ok?</div>
       <p>${"Opening hours are nine to five on weekdays. ".repeat(6)}</p></body>`,
      `${SITE_ORIGIN}/x`,
    );
    expect(page.text).not.toContain("uses cookies");
  });

  it("joins lines wrapped in the HTML source, but keeps <pre> as written", () => {
    expect(fixture("/about").text).toContain(
      "fifteen years in hospital dentistry. Our team of three dentists",
    );
    const page = extractHtml(
      `<body><h2>Hours</h2><pre>Mon  9-5\nTue  9-5</pre><p>${"Walk-ins welcome. ".repeat(12)}</p></body>`,
      `${SITE_ORIGIN}/pre`,
    );
    expect(page.text).toContain("Mon 9-5\nTue 9-5"); // normalizeText still collapses runs of spaces
  });

  it("collects absolute http(s) links from the whole page, including the menu", () => {
    const page = fixture("/");
    expect(page.links).toContain(`${SITE_ORIGIN}/services`);
    expect(page.links).toContain(`${SITE_ORIGIN}/services?utm_source=homepage#prices`);
    expect(page.links).toContain(`${SITE_ORIGIN}/files/new-patient-form.pdf`);
    expect(page.links).toContain("https://social.example/maple-dental");
    expect(page.links.some((link) => link.startsWith("mailto:"))).toBe(false);
  });

  it("reads the canonical URL and robots meta tags", () => {
    expect(fixture("/services").canonicalUrl).toBe(`${SITE_ORIGIN}/services`);
    expect(fixture("/about").canonicalUrl).toBeNull();
    expect(fixture("/draft")).toMatchObject({ noindex: true, nofollow: true });
    expect(fixture("/about")).toMatchObject({ noindex: false, nofollow: false });
  });

  it("doesn't run the page's scripts", () => {
    const page = extractHtml(
      `<html><body><p id="x">original text that is long enough to be kept as the page body</p>
       <script>document.getElementById("x").textContent = "changed by script"</script></body></html>`,
      `${SITE_ORIGIN}/script`,
    );
    expect(page.text).toContain("original text");
    expect(page.text).not.toContain("changed by script");
  });

  it("copes with empty or broken HTML", () => {
    expect(extractHtml("", `${SITE_ORIGIN}/empty`).text).toBe("");
    const broken = extractHtml("<p>Unclosed <b>tags <i>everywhere", `${SITE_ORIGIN}/broken`);
    expect(broken.text).toBe("Unclosed tags everywhere");
    expect(broken.title).toBe(`${SITE_ORIGIN}/broken`);
  });
});

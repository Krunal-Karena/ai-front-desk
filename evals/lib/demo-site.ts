import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { BusinessSettingsInput } from "@/lib/business/settings";
import type { FixtureResponse } from "../../test/fixtures/sites/dental-site";
import { fixtureFetch } from "../../test/fixtures/sites/fixture-fetch";

/**
 * "Bright Smile Dental": a fictional clinic whose website lives in fixtures/demo-site/.
 * The `.example` domain is reserved and never resolves, so the crawler can't reach a real
 * site by mistake. Pages are served from the files through the same fetch contract the
 * crawler uses in production, so seeding exercises the real ingestion pipeline.
 */

export const DEMO_ORIGIN = "https://brightsmile-dental.example";
export const DEMO_START_URL = `${DEMO_ORIGIN}/`;
export const DEMO_SITE_DIR = join(import.meta.dirname, "../../fixtures/demo-site");

/** Matches the hours, phone and email on the demo website. */
export const DEMO_BUSINESS: BusinessSettingsInput = {
  name: "Bright Smile Dental (demo)",
  type: "clinic",
  timezone: "America/Chicago",
  openingHours: {
    mon: [{ open: "08:00", close: "17:00" }],
    tue: [{ open: "10:00", close: "19:00" }],
    wed: [{ open: "08:00", close: "17:00" }],
    thu: [{ open: "10:00", close: "19:00" }],
    fri: [{ open: "08:00", close: "17:00" }],
    sat: [{ open: "08:00", close: "12:00" }],
    sun: [],
  },
  appointmentMinutes: 60,
  handoffEmail: "hello@brightsmile-dental.example",
  handoffPhone: "(555) 010-4477",
  allowedOrigins: [],
};

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".xml": "application/xml",
  ".txt": "text/plain",
};

/** fixtures/demo-site as URL path → response: `index.html` → `/`, `services/kids.html` → `/services/kids`. */
export function loadDemoSite(dir = DEMO_SITE_DIR): Record<string, FixtureResponse> {
  const site: Record<string, FixtureResponse> = {};
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const rel = relative(dir, file).split(sep).join("/");
    const ext = rel.slice(rel.lastIndexOf("."));
    const contentType = CONTENT_TYPES[ext];
    if (!contentType) continue;
    const path =
      rel === "index.html"
        ? "/"
        : ext === ".html"
          ? `/${rel.slice(0, -".html".length)}`
          : `/${rel}`;
    site[path] = { status: 200, contentType, body: readFileSync(file, "utf8") };
  }
  return site;
}

/** A crawler fetch that serves the demo site from disk. */
export function demoSiteFetch() {
  return fixtureFetch(DEMO_ORIGIN, loadDemoSite()).fetch;
}

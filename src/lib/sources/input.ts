import { z } from "zod";
import { normalizeText } from "./text";

/**
 * What an owner can add as knowledge, and the rules for each kind.
 * Pure module: safe for client and server.
 */

export const SOURCE_TYPES = ["url", "faq", "file"] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];

/** pending → processing → ready | failed. Ingestion (Phase 2) moves sources along. */
export const SOURCE_STATUSES = ["pending", "processing", "ready", "failed"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];

export const MIN_TEXT_CHARS = 20;
export const MAX_FAQ_CHARS = 100_000;

// ── Website URL (with a first SSRF defense) ──────────────────────────────────

/**
 * True if a hostname must never be fetched by our server.
 *
 * SSRF: our crawler (task 2.1) fetches URLs that owners type in. Without this,
 * "http://169.254.169.254/" (cloud metadata) or "http://localhost:5432" would
 * make *our server* talk to internal services on the attacker's behalf.
 *
 * Here we reject IP literals and internal-looking names up front. Real business
 * sites always have a domain name. This is only layer one: a public-looking
 * domain can still resolve to a private IP, so the crawler re-checks the
 * resolved address before every request (task 2.1).
 *
 * `hostname` must come from `new URL()`, which already normalizes tricks like
 * "http://2130706433/" or "http://0x7f.1/" into "127.0.0.1".
 */
export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return true; // any IPv6 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true; // any IPv4 literal
  if (!host.includes(".")) return true; // "localhost", "intranet", ...
  return [".localhost", ".local", ".internal", ".lan", ".home.arpa"].some((suffix) =>
    host.endsWith(suffix),
  );
}

/** Owner-typed website → normalized absolute URL, or an issue explaining why not. */
export const sourceUrlSchema = z
  .string()
  .trim()
  .min(1, { error: "Enter a website address" })
  .max(2000)
  .transform((value, ctx) => {
    const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value}`;
    let url: URL;
    try {
      url = new URL(withScheme);
    } catch {
      ctx.issues.push({ code: "custom", message: "That isn't a valid web address", input: value });
      return z.NEVER;
    }

    const problem =
      url.protocol !== "http:" && url.protocol !== "https:"
        ? "Only http:// and https:// addresses are supported"
        : url.username || url.password
          ? "Addresses with a username or password aren't allowed"
          : url.port
            ? "Use the standard web port (no :port in the address)"
            : isBlockedHostname(url.hostname)
              ? "Use the public domain name of the website"
              : null;
    if (problem) {
      ctx.issues.push({ code: "custom", message: problem, input: value });
      return z.NEVER;
    }

    url.hash = "";
    return url.href;
  });

// ── Pasted FAQ ───────────────────────────────────────────────────────────────

export const faqSourceSchema = z.object({
  title: z.string().trim().min(2, { error: "At least 2 characters" }).max(120),
  content: z
    .string()
    .transform(normalizeText)
    .pipe(
      z
        .string()
        .min(MIN_TEXT_CHARS, { error: `At least ${MIN_TEXT_CHARS} characters` })
        .max(MAX_FAQ_CHARS, {
          error: `At most ${MAX_FAQ_CHARS.toLocaleString("en-US")} characters`,
        }),
    ),
});

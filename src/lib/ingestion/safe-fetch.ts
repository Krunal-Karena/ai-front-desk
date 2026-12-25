import "server-only";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import type { LookupFunction } from "node:net";
import { Agent, fetch } from "undici";
import { sourceUrlSchema } from "@/lib/sources/input";
import { isPublicAddress } from "./ip";

/**
 * The only way ingestion code reaches the internet.
 *
 * Owners type URLs, so a URL can point anywhere, including at our own servers (SSRF).
 * Three checks, because each alone has a gap:
 *   1. Every URL (the first one and every redirect hop) must pass `sourceUrlSchema`:
 *      http(s), no IP literals, no internal names, no ports, no credentials.
 *   2. At connect time, every IP the hostname resolves to must be public. Checking at
 *      connect time (not before calling fetch) closes DNS rebinding, where a name
 *      resolves to a public IP when we check and to 127.0.0.1 when we connect.
 *   3. Redirects are followed by hand so that 1 runs on each hop.
 * Plus limits on time, size and content type, so one bad page can't hang or flood us.
 */

// An honest name, so site owners can recognise us in their logs and in robots.txt rules.
export const CRAWLER_USER_AGENT = "AIFrontDeskBot/0.1";

export type SafeFetchOptions = {
  /** Allowed media types, e.g. ["text/html"]. Checked against the Content-Type header. */
  accept: readonly string[];
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
};

export type SafeFetchResult =
  | { ok: true; url: string; status: number; contentType: string; body: string }
  | { ok: false; url: string; status?: number; reason: SafeFetchFailure; message: string };

export type SafeFetchFailure =
  | "blocked" // SSRF policy said no
  | "http_error" // non-2xx status
  | "too_many_redirects"
  | "wrong_content_type"
  | "too_large"
  | "timeout"
  | "network"; // DNS failure, refused connection, TLS error…

export type SafeFetch = (url: string, options: SafeFetchOptions) => Promise<SafeFetchResult>;

const DEFAULTS = { maxBytes: 2 * 1024 * 1024, timeoutMs: 10_000, maxRedirects: 5 };
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

class BlockedAddressError extends Error {
  constructor(hostname: string, address: string) {
    super(`${hostname} resolves to a non-public address (${address})`);
    this.name = "BlockedAddressError";
  }
}

/**
 * Wraps a DNS lookup so the connection fails if ANY resolved address isn't public.
 * Node calls this from inside `connect`, so the IP we check is the IP we connect to.
 */
export function guardLookup(
  baseLookup: typeof dnsLookup,
  isAllowedAddress: (address: string) => boolean,
): LookupFunction {
  return (hostname, options, callback) => {
    baseLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
      if (error) return callback(error, "", 0);
      const blocked = addresses.find((entry) => !isAllowedAddress(entry.address));
      if (blocked) return callback(new BlockedAddressError(hostname, blocked.address), "", 0);
      const first = addresses[0];
      if (!first) return callback(new Error(`No addresses for ${hostname}`), "", 0);
      if (options.all) return callback(null, addresses);
      return callback(null, first.address, first.family);
    });
  };
}

export type SafeFetchDeps = {
  /** Policy for every URL, including redirect targets. Returns an error message or null. */
  checkUrl: (url: string) => string | null;
  lookup: typeof dnsLookup;
  isAllowedAddress: (address: string) => boolean;
};

const productionDeps: SafeFetchDeps = {
  checkUrl: (url) => {
    const parsed = sourceUrlSchema.safeParse(url);
    return parsed.success ? null : (parsed.error.issues[0]?.message ?? "URL not allowed");
  },
  lookup: dnsLookup,
  isAllowedAddress: isPublicAddress,
};

/** Builds a fetcher. Production code uses `safeFetch`; tests inject a looser policy. */
export function createSafeFetch(deps: SafeFetchDeps): SafeFetch {
  const dispatcher = new Agent({
    connect: { lookup: guardLookup(deps.lookup, deps.isAllowedAddress) },
    // Keep idle sockets briefly: a crawl makes many requests to one host.
    keepAliveTimeout: 5_000,
  });

  return async (startUrl, options) => {
    const { maxBytes, timeoutMs, maxRedirects } = { ...DEFAULTS, ...options };
    // One deadline for the whole redirect chain plus the body download.
    const signal = AbortSignal.timeout(timeoutMs);
    let url = startUrl;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      const policyError = deps.checkUrl(url);
      if (policyError) return { ok: false, url, reason: "blocked", message: policyError };

      let response: Awaited<ReturnType<typeof fetch>>;
      try {
        response = await fetch(url, {
          dispatcher,
          redirect: "manual",
          signal,
          headers: {
            "user-agent": CRAWLER_USER_AGENT,
            accept: [...options.accept, "*/*;q=0.1"].join(", "),
          },
        });
      } catch (error) {
        return failFromError(url, error);
      }

      if (REDIRECT_STATUSES.has(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) {
          return {
            ok: false,
            url,
            status: response.status,
            reason: "http_error",
            message: "Redirect without a Location header",
          };
        }
        url = new URL(location, url).href; // Location may be relative
        continue;
      }

      if (response.status < 200 || response.status > 299) {
        await response.body?.cancel();
        return {
          ok: false,
          url,
          status: response.status,
          reason: "http_error",
          message: `HTTP ${response.status}`,
        };
      }

      const contentType = response.headers.get("content-type") ?? "";
      const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!options.accept.includes(mediaType)) {
        await response.body?.cancel();
        return {
          ok: false,
          url,
          status: response.status,
          reason: "wrong_content_type",
          message: `Expected ${options.accept.join(" or ")}, got ${mediaType || "no content type"}`,
        };
      }

      // Content-Length can lie or be missing, so we also count bytes while reading.
      const declared = Number(response.headers.get("content-length"));
      if (declared > maxBytes) {
        await response.body?.cancel();
        return tooLarge(url, response.status, maxBytes);
      }

      let bytes: Uint8Array | null;
      try {
        bytes = await readCapped(response.body, maxBytes);
      } catch (error) {
        return failFromError(url, error);
      }
      if (!bytes) return tooLarge(url, response.status, maxBytes);

      return {
        ok: true,
        url,
        status: response.status,
        contentType: mediaType,
        body: decode(bytes, contentType),
      };
    }

    return {
      ok: false,
      url,
      reason: "too_many_redirects",
      message: `More than ${maxRedirects} redirects`,
    };
  };
}

export const safeFetch: SafeFetch = createSafeFetch(productionDeps);

/** Reads a body stream; returns null (and stops downloading) once it passes `maxBytes`. */
async function readCapped(
  body: AsyncIterable<Uint8Array> | null,
  maxBytes: number,
): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of body) {
    total += chunk.byteLength;
    // Leaving a for-await loop early cancels the stream, so the download stops here.
    if (total > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Uses the charset from Content-Type when the runtime knows it, else UTF-8. */
function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(charset ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes); // unknown charset label
  }
}

function tooLarge(url: string, status: number, maxBytes: number): SafeFetchResult {
  return {
    ok: false,
    url,
    status,
    reason: "too_large",
    message: `Larger than ${Math.round(maxBytes / 1024)} KB`,
  };
}

function failFromError(url: string, error: unknown): SafeFetchResult {
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return { ok: false, url, reason: "timeout", message: "The site took too long to respond" };
  }
  // undici wraps connect errors: fetch() throws TypeError("fetch failed") with the cause.
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (current instanceof BlockedAddressError) {
      return { ok: false, url, reason: "blocked", message: current.message };
    }
  }
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const message = cause instanceof Error ? cause.message : "Network error";
  return { ok: false, url, reason: "network", message };
}

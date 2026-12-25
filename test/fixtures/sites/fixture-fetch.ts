import type { SafeFetch, SafeFetchResult } from "../../../src/lib/ingestion/safe-fetch";
import type { FixtureResponse } from "./dental-site";

/**
 * A stand-in for `safeFetch` that serves a fixture site from memory, with the same
 * contract: follows redirects, checks the content type, reports the final URL.
 * `calls` records every URL requested, so tests can assert what was (not) fetched.
 */
export function fixtureFetch(origin: string, site: Record<string, FixtureResponse>) {
  const calls: string[] = [];
  const fetch: SafeFetch = async (startUrl, options) => {
    let url = startUrl;
    for (let hop = 0; hop <= 5; hop++) {
      calls.push(url);
      const parsed = new URL(url);
      const response =
        parsed.origin === origin
          ? (site[parsed.pathname + parsed.search] ?? site[parsed.pathname])
          : undefined;
      if (!response) {
        return {
          ok: false,
          url,
          status: 404,
          reason: "http_error",
          message: "HTTP 404",
        } satisfies SafeFetchResult;
      }
      if (response.location) {
        url = new URL(response.location, url).href;
        continue;
      }
      if (response.status >= 400) {
        return {
          ok: false,
          url,
          status: response.status,
          reason: "http_error",
          message: `HTTP ${response.status}`,
        };
      }
      const mediaType = response.contentType.split(";")[0]?.trim() ?? "";
      if (!options.accept.includes(mediaType)) {
        return {
          ok: false,
          url,
          status: 200,
          reason: "wrong_content_type",
          message: `got ${mediaType}`,
        };
      }
      return {
        ok: true,
        url,
        status: response.status,
        contentType: mediaType,
        body: response.body,
      };
    }
    return { ok: false, url, reason: "too_many_redirects", message: "loop" };
  };
  return { fetch, calls };
}

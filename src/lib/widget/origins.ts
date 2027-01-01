/**
 * Which websites may show a business's widget, as HTTP headers. Pure, so unit-tested.
 *
 * Three different checks, because the widget involves three kinds of request:
 *
 * 1. widget.js on the business's site fetches GET /api/widget/config. That request comes
 *    *from the host site*, so its `Origin` header says which site is asking: we answer
 *    only allowed origins (CORS). This lets the loader stop quietly on other sites.
 * 2. The host page loads /embed/[key] in an iframe. The response carries
 *    `Content-Security-Policy: frame-ancestors …`: the browser itself refuses to render
 *    the page inside any site not on the list. This is the check that can't be skipped by
 *    copying the script tag or writing the iframe by hand.
 * 3. The chat inside the iframe calls POST /api/chat. That request comes from *our* origin
 *    (the iframe's), so /api/chat accepts only its own origin (isSameOrigin below).
 */

/** Allowed if the request's Origin is exactly one of the business's saved origins. */
export function isAllowedOrigin(origin: string | null, allowedOrigins: readonly string[]): boolean {
  return origin !== null && allowedOrigins.includes(origin);
}

/**
 * The CSP for the embed page. `'self'` keeps our own dashboard able to frame it;
 * with no allowed sites, nobody else can.
 */
export function embedContentSecurityPolicy(allowedOrigins: readonly string[]): string {
  return `frame-ancestors ${["'self'", ...allowedOrigins].join(" ")}`;
}

/** For an unknown key: the 404 page may not be framed anywhere. */
export const EMBED_CSP_UNKNOWN = "frame-ancestors 'none'";

/**
 * CORS response headers for an allowed origin. We echo the one origin (never "*"), and
 * `Vary: Origin` tells caches that the answer differs per asking site.
 */
export function corsHeaders(origin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

/**
 * For our own endpoints called from our own pages (the playground, the embed iframe).
 * Browsers always send `Origin` on a POST; a different one means another website's
 * script is calling us directly. No Origin = not a browser (curl, tests): rate limits
 * (task 6.2) handle those, since a non-browser can claim any Origin anyway.
 */
export function isSameOrigin(origin: string | null, appOrigin: string): boolean {
  return origin === null || origin === appOrigin;
}

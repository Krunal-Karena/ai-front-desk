import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { getBusinessByPublicKey } from "@/lib/db/conversations";
import { EMBED_CSP_UNKNOWN, embedContentSecurityPolicy } from "@/lib/widget/origins";

/**
 * Runs before matching requests render. Next.js allows one Proxy file, so it has two jobs:
 *
 * - /dashboard: optimistic sign-in check (see dashboardProxy).
 * - /embed/[key]: which websites may frame the widget's chat (see embedProxy).
 *
 * Next.js 16 runs Proxy on Node.js, so the embed check can use the normal DB client.
 */
export async function proxy(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith("/embed/")) return embedProxy(request);
  return dashboardProxy(request);
}

/**
 * No session cookie → redirect to sign-in. It only checks that a cookie *exists* (no DB
 * lookup), so it is NOT a security boundary: a forged or expired cookie passes here. The
 * real check is requireUser() on the server, in every protected page and action.
 */
function dashboardProxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }
  return NextResponse.next();
}

/**
 * Sets `Content-Security-Policy: frame-ancestors 'self' <allowed sites>` on the chat page
 * inside the widget's iframe. The browser enforces it, so the chat can't be shown on a
 * site the owner didn't list, even by someone who copies the script tag or writes the
 * iframe by hand. Done here because the header depends on the business (a database
 * lookup), and pages can't set response headers.
 */
async function embedProxy(request: NextRequest) {
  const key = request.nextUrl.pathname.split("/")[2] ?? "";
  const business = await getBusinessByPublicKey(decodeURIComponent(key));
  const response = NextResponse.next();
  response.headers.set(
    "Content-Security-Policy",
    business ? embedContentSecurityPolicy(business.allowedOrigins) : EMBED_CSP_UNKNOWN,
  );
  return response;
}

export const config = {
  matcher: ["/dashboard/:path*", "/embed/:key"],
};

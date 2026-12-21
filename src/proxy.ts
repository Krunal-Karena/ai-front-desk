import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic check before /dashboard renders: no session cookie → redirect to sign-in.
 *
 * It only checks that a cookie *exists* (no DB lookup), so it is NOT a security
 * boundary. A forged or expired cookie passes here. The real check is
 * requireUser() on the server, in every protected page and action.
 */
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    return NextResponse.redirect(new URL("/sign-in", request.url));
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*"],
};

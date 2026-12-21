import "server-only";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import * as schema from "@/lib/db/schema";

/**
 * Better Auth server instance: password hashing, sessions, cookies, CSRF checks
 * and rate limiting for the /api/auth/* endpoints.
 *
 * Sessions are rows in the `session` table; the browser only holds an opaque,
 * signed, HttpOnly cookie. Signing out (or deleting the row) ends the session.
 */
export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    // MVP: no email provider yet, so no verification step (see task notes).
    requireEmailVerification: false,
  },
  // Lets server actions set auth cookies through Next's cookies() API. Must be last.
  plugins: [nextCookies()],
});

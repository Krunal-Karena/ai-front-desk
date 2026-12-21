import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "./auth";

/** The narrow user shape the app needs. Don't pass the raw session around. */
export type CurrentUser = { id: string; name: string; email: string };

/**
 * Reads the session cookie and validates it against the `session` table.
 * This is the real authentication check; the proxy redirect is only a convenience.
 * With Cache Components, call it from a component inside a <Suspense> boundary.
 */
export async function getCurrentUser(): Promise<CurrentUser | null> {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return null;
  const { id, name, email } = session.user;
  return { id, name, email };
}

/** Like getCurrentUser, but sends signed-out visitors to /sign-in. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/sign-in");
  return user;
}

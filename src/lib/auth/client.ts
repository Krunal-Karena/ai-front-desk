import { createAuthClient } from "better-auth/react";

/**
 * Browser-side auth client. Calls our /api/auth/* routes (same origin), so the
 * server sets the HttpOnly session cookie; JavaScript never sees the token.
 */
export const authClient = createAuthClient();

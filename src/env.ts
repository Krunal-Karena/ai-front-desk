import "server-only";
import { parseEnv } from "@/lib/env/schema";

/**
 * Validated, typed environment for server code.
 * Import `env` instead of reading `process.env` directly.
 * `server-only` makes the build fail if a client component imports this file,
 * so secrets can never end up in the browser bundle.
 */
export const env = parseEnv(process.env);

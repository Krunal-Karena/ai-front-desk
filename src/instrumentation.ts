/**
 * Next.js calls `register()` once when a server instance starts, before it
 * handles any request. We validate the environment here so a bad config
 * crashes at boot with a clear message (fail fast).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { parseEnv } = await import("@/lib/env/schema");
    parseEnv(process.env);
  }
}

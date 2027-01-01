import "server-only";
import { createHash } from "node:crypto";
import { hitRateLimit, pruneRateLimits } from "@/lib/db/rate-limits";
import {
  clientIp,
  RATE_LIMITS,
  retryAfterSeconds,
  windowStart,
  type RateLimitName,
} from "./limits";

/** One limit to check: which one, and for whom (an IP hash, a conversation id, …). */
export type RateLimitCheck = { limit: RateLimitName; subject: string };

export type RateLimitResult =
  { ok: true } | { ok: false; limit: RateLimitName; retryAfterSeconds: number };

/** Roughly one request in a hundred also deletes expired counters, so no cron job is needed. */
const PRUNE_PROBABILITY = 0.01;
const KEEP_COUNTERS_MS = 2 * 24 * 60 * 60 * 1000; // longer than the longest window

/**
 * Counts this request against each limit, in order, and stops at the first one that's
 * exceeded (later limits aren't charged for a request that's refused anyway).
 */
export async function checkRateLimits(
  checks: readonly RateLimitCheck[],
  now = new Date(),
): Promise<RateLimitResult> {
  if (Math.random() < PRUNE_PROBABILITY) {
    await pruneRateLimits(new Date(now.getTime() - KEEP_COUNTERS_MS));
  }
  for (const { limit, subject } of checks) {
    const { max, windowSeconds } = RATE_LIMITS[limit];
    const count = await hitRateLimit(`${limit}:${subject}`, windowStart(now, windowSeconds));
    if (count > max) {
      return { ok: false, limit, retryAfterSeconds: retryAfterSeconds(now, windowSeconds) };
    }
  }
  return { ok: true };
}

/**
 * The request's IP, hashed, as a limit subject. Counters don't need the address itself,
 * and we'd rather not store visitors' IPs. (A plain hash of an IPv4 address can be
 * reversed by trying all 4 billion, so this is pseudonymous, not anonymous; the rows
 * are deleted after two days either way.)
 */
export function ipSubject(request: Request): string {
  return createHash("sha256").update(clientIp(request.headers)).digest("hex").slice(0, 32);
}

/**
 * 429 Too Many Requests. `Retry-After` is the standard header saying how many seconds to
 * wait; the JSON body carries the same for our own client.
 */
export function rateLimitedResponse(
  result: Extract<RateLimitResult, { ok: false }>,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error: "rate_limited", retryAfterSeconds: result.retryAfterSeconds },
    {
      status: 429,
      headers: { ...headers, "Retry-After": String(result.retryAfterSeconds) },
    },
  );
}

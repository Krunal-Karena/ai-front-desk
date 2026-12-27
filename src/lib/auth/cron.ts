import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Checks the `Authorization` header of a cron request.
 *
 * Vercel Cron calls our endpoint with `Authorization: Bearer <CRON_SECRET>` when that env
 * var is set. Without the check, anyone could call /api/ingest/step and make us crawl and
 * spend embedding credits. No secret configured → always refuse.
 *
 * The comparison is constant-time: a plain `===` can return sooner when the first
 * characters differ, and timing those answers could reveal the secret bit by bit. Hashing
 * both sides first gives equal-length inputs, which `timingSafeEqual` requires.
 */
export function isAuthorizedCron(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

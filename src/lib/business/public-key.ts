import { randomBytes } from "node:crypto";

/**
 * Public widget key, e.g. "pk_3fJ9kq...". It sits in the business's website HTML,
 * so it is NOT a secret: it only says *which* business the widget belongs to.
 * Protection comes from the origin allowlist and rate limiting, not from hiding it.
 *
 * 18 random bytes = 144 bits: unguessable, and 24 characters in base64url
 * (URL-safe, so it can appear in /embed/<key> paths).
 */
export function generatePublicKey(): string {
  return `pk_${randomBytes(18).toString("base64url")}`;
}

export const PUBLIC_KEY_PATTERN = /^pk_[A-Za-z0-9_-]{24}$/;

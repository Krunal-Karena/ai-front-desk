/**
 * Rate limits for the public endpoints, and the pure math behind them.
 *
 * Each limit is a *fixed-window counter*: time is cut into windows of `windowSeconds`
 * (12:04:00–12:04:59, 12:05:00–…), each (key, window) has a counter, and a request is
 * refused once its counter passes `max`. Simple and cheap, with one known weakness: a
 * client can fit up to 2×max into a short burst straddling a window boundary. For abuse
 * control (not billing) that's acceptable.
 *
 * Why several limits: each one catches what the others miss.
 * - per IP: one client hammering the chat (most abuse);
 * - per conversation: one long-running session, even if the client changes IP;
 * - per business: a spread-out attack from many IPs. This one bounds what a single
 *   business's widget can cost in LLM calls per day, whoever is sending.
 */

export type RateLimit = { max: number; windowSeconds: number };

export const RATE_LIMITS = {
  chatPerIp: { max: 20, windowSeconds: 60 },
  chatPerConversation: { max: 40, windowSeconds: 60 * 60 },
  chatPerBusiness: { max: 1000, windowSeconds: 24 * 60 * 60 },
  widgetConfigPerIp: { max: 60, windowSeconds: 60 },
} as const satisfies Record<string, RateLimit>;

export type RateLimitName = keyof typeof RATE_LIMITS;

/**
 * The start of the window `now` falls in. Windows are aligned to the Unix epoch, so every
 * server instance computes the same window without talking to the others.
 */
export function windowStart(now: Date, windowSeconds: number): Date {
  const windowMs = windowSeconds * 1000;
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}

/** Whole seconds until the current window ends: the `Retry-After` value (at least 1). */
export function retryAfterSeconds(now: Date, windowSeconds: number): number {
  const end = windowStart(now, windowSeconds).getTime() + windowSeconds * 1000;
  return Math.max(1, Math.ceil((end - now.getTime()) / 1000));
}

/**
 * The visitor's IP address, as reported by the proxy in front of us.
 *
 * Our server only sees the connection from the hosting platform's proxy, which adds the
 * real client address in `x-forwarded-for` ("client, proxy1, proxy2"). On Vercel the
 * platform sets this header itself (a client-sent value is overwritten), so the first
 * entry can be trusted. Self-hosted without such a proxy, a client could send any value:
 * then this must read whatever header that setup's proxy guarantees instead.
 */
export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}

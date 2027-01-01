import { describe, expect, it } from "vitest";
import { requestErrorMessage } from "./request-errors";

describe("requestErrorMessage", () => {
  it("tells a rate-limited visitor how long to wait", () => {
    expect(requestErrorMessage(429, { error: "rate_limited", retryAfterSeconds: 23 })).toBe(
      "Too many messages right now. Please try again in 23 seconds.",
    );
    expect(requestErrorMessage(429, { error: "rate_limited", retryAfterSeconds: 1 })).toContain(
      "1 second.",
    );
    expect(requestErrorMessage(429, { error: "rate_limited", retryAfterSeconds: 1800 })).toContain(
      "about 30 minutes",
    );
  });

  it("points to the business itself when the wait is hours (the daily business limit)", () => {
    const message = requestErrorMessage(429, { error: "rate_limited", retryAfterSeconds: 53_000 });
    expect(message).toMatch(/unavailable right now.*contact the business directly/);
    expect(requestErrorMessage(429, null)).toBe(message);
  });

  it("explains an oversized message", () => {
    expect(requestErrorMessage(413, { error: "body_too_large" })).toMatch(/too long/);
  });

  it("keeps the status and code for anything else", () => {
    expect(requestErrorMessage(404, { error: "unknown_key" })).toBe(
      "Request failed (404: unknown_key)",
    );
    expect(requestErrorMessage(500, "oops")).toBe("Request failed (500)");
  });
});

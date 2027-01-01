import { describe, expect, it } from "vitest";
import { clientIp, retryAfterSeconds, windowStart } from "./limits";

describe("windowStart", () => {
  it("rounds down to the start of the window", () => {
    const now = new Date("2027-01-01T12:04:37.250Z");
    expect(windowStart(now, 60).toISOString()).toBe("2027-01-01T12:04:00.000Z");
    expect(windowStart(now, 3600).toISOString()).toBe("2027-01-01T12:00:00.000Z");
    expect(windowStart(now, 86400).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("puts a time exactly on a boundary in the new window", () => {
    const now = new Date("2027-01-01T12:05:00.000Z");
    expect(windowStart(now, 60).toISOString()).toBe("2027-01-01T12:05:00.000Z");
  });
});

describe("retryAfterSeconds", () => {
  it("counts the seconds left in the window, rounded up", () => {
    expect(retryAfterSeconds(new Date("2027-01-01T12:04:37.250Z"), 60)).toBe(23);
    expect(retryAfterSeconds(new Date("2027-01-01T12:30:00.000Z"), 3600)).toBe(1800);
  });

  it("is at least 1", () => {
    expect(retryAfterSeconds(new Date("2027-01-01T12:04:59.999Z"), 60)).toBe(1);
  });
});

describe("clientIp", () => {
  it("takes the first x-forwarded-for entry (the client; later ones are proxies)", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1, 10.0.0.2" });
    expect(clientIp(headers)).toBe("203.0.113.7");
  });

  it("falls back to x-real-ip, then to a shared 'unknown' bucket", () => {
    expect(clientIp(new Headers({ "x-real-ip": "198.51.100.4" }))).toBe("198.51.100.4");
    expect(clientIp(new Headers())).toBe("unknown");
  });
});

import { describe, expect, it } from "vitest";
import { corsHeaders, embedContentSecurityPolicy, isAllowedOrigin, isSameOrigin } from "./origins";

describe("isAllowedOrigin", () => {
  const allowed = ["https://maple.example", "http://localhost:5500"];

  it("accepts exact matches only", () => {
    expect(isAllowedOrigin("https://maple.example", allowed)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5500", allowed)).toBe(true);
    expect(isAllowedOrigin("http://maple.example", allowed)).toBe(false); // scheme differs
    expect(isAllowedOrigin("https://www.maple.example", allowed)).toBe(false);
    expect(isAllowedOrigin("https://maple.example.evil.example", allowed)).toBe(false);
  });

  it("rejects a missing Origin and an empty allowlist", () => {
    expect(isAllowedOrigin(null, allowed)).toBe(false);
    expect(isAllowedOrigin("https://maple.example", [])).toBe(false);
  });
});

describe("embedContentSecurityPolicy", () => {
  it("lists our own origin plus the business's sites", () => {
    expect(embedContentSecurityPolicy(["https://maple.example"])).toBe(
      "frame-ancestors 'self' https://maple.example",
    );
    expect(embedContentSecurityPolicy([])).toBe("frame-ancestors 'self'");
  });
});

describe("corsHeaders", () => {
  it("echoes the one allowed origin and varies the cache by Origin", () => {
    expect(corsHeaders("https://maple.example")).toMatchObject({
      "Access-Control-Allow-Origin": "https://maple.example",
      Vary: "Origin",
    });
  });
});

describe("isSameOrigin", () => {
  it("accepts our origin or none, and rejects other sites", () => {
    expect(isSameOrigin("https://app.example", "https://app.example")).toBe(true);
    expect(isSameOrigin(null, "https://app.example")).toBe(true);
    expect(isSameOrigin("https://evil.example", "https://app.example")).toBe(false);
  });
});

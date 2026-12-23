import { describe, expect, it } from "vitest";
import { PUBLIC_KEY_PATTERN, generatePublicKey } from "./public-key";

describe("generatePublicKey", () => {
  it("produces pk_ + 24 URL-safe characters", () => {
    expect(generatePublicKey()).toMatch(PUBLIC_KEY_PATTERN);
  });

  it("is unique across many calls", () => {
    const keys = new Set(Array.from({ length: 1000 }, generatePublicKey));
    expect(keys.size).toBe(1000);
  });
});

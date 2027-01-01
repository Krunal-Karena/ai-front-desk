import { describe, expect, it } from "vitest";
import { DEFAULT_WIDGET_COLOR, defaultGreeting, isHexColor, readableTextColor } from "./appearance";

describe("isHexColor", () => {
  it.each(["#18181b", "#FFFFFF", "#0a7cff"])("accepts %s", (value) => {
    expect(isHexColor(value)).toBe(true);
  });

  it.each(["18181b", "#fff", "#12345g", "red", "#000000; background:url(x)", 123, null])(
    "rejects %j",
    (value) => {
      expect(isHexColor(value)).toBe(false);
    },
  );
});

describe("readableTextColor", () => {
  it.each([
    [DEFAULT_WIDGET_COLOR, "#ffffff"],
    ["#000000", "#ffffff"],
    ["#1d4ed8", "#ffffff"], // dark blue
    ["#ffffff", "#000000"],
    ["#facc15", "#000000"], // yellow
    ["#22d3ee", "#000000"], // light cyan
  ])("%s → %s", (background, expected) => {
    expect(readableTextColor(background)).toBe(expected);
  });
});

describe("defaultGreeting", () => {
  it("names the business", () => {
    expect(defaultGreeting("Maple Dental")).toContain("Maple Dental");
  });
});

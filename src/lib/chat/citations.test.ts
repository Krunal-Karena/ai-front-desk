import { describe, expect, it } from "vitest";
import { citedNumbers, extractCitations, splitCitations, stripCitationMarkers } from "./citations";
import type { Citation } from "./types";

const SOURCES: Citation[] = [
  { n: 1, title: "Pricing", url: "https://maple.example/pricing" },
  { n: 2, title: "Hours", url: "https://maple.example/hours" },
  { n: 3, title: "FAQ", url: null },
];

describe("citedNumbers", () => {
  it("reads single, adjacent and comma-separated markers in order of first appearance", () => {
    expect(citedNumbers("Cleaning is $120 [2]. We open at 8 [1][2]. Parking [3, 1].")).toEqual([
      2, 1, 3,
    ]);
  });

  it("ignores brackets that aren't numeric markers", () => {
    expect(citedNumbers("See [the FAQ] or [] or [1a]. No sources here.")).toEqual([]);
  });
});

describe("extractCitations", () => {
  it("returns the cited sources in citation order", () => {
    expect(extractCitations("Open 8 to 5 [2]. Cleaning $120 [1].", SOURCES)).toEqual([
      SOURCES[1],
      SOURCES[0],
    ]);
  });

  it("drops numbers that match no source", () => {
    expect(extractCitations("Something [7] and [3].", SOURCES)).toEqual([SOURCES[2]]);
  });

  it("is empty when nothing is cited", () => {
    expect(extractCitations("Hello! How can I help?", SOURCES)).toEqual([]);
  });
});

describe("stripCitationMarkers", () => {
  it("removes markers and the space before punctuation they leave", () => {
    expect(stripCitationMarkers("Cleaning is $120 [1]. We open at 8 [1][2], Monday [3, 1]!")).toBe(
      "Cleaning is $120. We open at 8, Monday!",
    );
  });

  it("keeps line breaks", () => {
    expect(stripCitationMarkers("- Cleaning [1]\n- Whitening [2]")).toBe("- Cleaning\n- Whitening");
  });
});

describe("splitCitations", () => {
  it("separates text from markers", () => {
    expect(splitCitations("Cleaning is $120 [1]. Open 8-5 [1, 2].")).toEqual([
      { type: "text", text: "Cleaning is $120 " },
      { type: "cite", numbers: [1] },
      { type: "text", text: ". Open 8-5 " },
      { type: "cite", numbers: [1, 2] },
      { type: "text", text: "." },
    ]);
  });

  it("leaves a half-streamed marker as text", () => {
    expect(splitCitations("Cleaning is $120 [1")).toEqual([
      { type: "text", text: "Cleaning is $120 [1" },
    ]);
  });
});

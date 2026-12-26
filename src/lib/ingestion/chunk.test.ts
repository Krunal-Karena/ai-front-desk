import { describe, expect, it } from "vitest";
import { chunkDocument, embeddingInput, parseSections, splitToFit, type Chunk } from "./chunk";
import { estimateTokens } from "./tokens";

/** Tests count words as tokens: sizes become easy to reason about. */
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
const small = { maxTokens: 40, overlapTokens: 8, countTokens: words };

/** n distinct sentences of 6 words each: "Sentence 1 is about topic one." */
function sentences(n: number, topic = "topic"): string {
  return Array.from({ length: n }, (_, i) => `Sentence ${i + 1} is about ${topic} ${i + 1}.`).join(
    " ",
  );
}

const doc = (text: string) => ({
  sourceUrl: "https://site.example/page",
  title: "Page | Site",
  text,
});

describe("parseSections", () => {
  it("tracks the heading path through nested and sibling headings", () => {
    const sections = parseSections(
      [
        "Intro text.",
        "# Services",
        "All services.",
        "## Prices",
        "Cheap.",
        "### Plans",
        "Monthly.",
        "## Insurance",
        "PPO.",
      ].join("\n\n"),
    );
    expect(sections.map((section) => section.path)).toEqual([
      [],
      ["Services"],
      ["Services", "Prices"],
      ["Services", "Prices", "Plans"],
      ["Services", "Insurance"], // a sibling ## closes ## Prices and ### Plans
    ]);
    expect(sections[2]?.blocks).toEqual(["## Prices", "Cheap."]);
  });

  it("keeps lists and tables as single blocks", () => {
    const [section] = parseSections("- one\n- two\n- three\n\nA | B\nC | D");
    expect(section?.blocks).toEqual(["- one\n- two\n- three", "A | B\nC | D"]);
  });
});

describe("splitToFit", () => {
  it("leaves pieces that fit alone", () => {
    expect(splitToFit("short text", 10, words)).toEqual(["short text"]);
  });

  it("splits by lines first, then sentences, then words", () => {
    const list = Array.from({ length: 10 }, (_, i) => `- item number ${i}`).join("\n"); // 40 words
    const byLines = splitToFit(list, 12, words);
    expect(byLines.every((piece) => piece.split("\n").every((line) => line.startsWith("- ")))).toBe(
      true,
    );

    const prose = sentences(5); // 30 words, one line
    expect(splitToFit(prose, 12, words)).toEqual([
      "Sentence 1 is about topic 1. Sentence 2 is about topic 2.",
      "Sentence 3 is about topic 3. Sentence 4 is about topic 4.",
      "Sentence 5 is about topic 5.",
    ]);

    const noPunctuation = Array.from({ length: 25 }, (_, i) => `w${i}`).join(" ");
    const byWords = splitToFit(noPunctuation, 10, words);
    expect(byWords).toHaveLength(3);
    expect(byWords.every((piece) => words(piece) <= 10)).toBe(true);
  });

  it("slices a single enormous token by characters as a last resort", () => {
    const pieces = splitToFit("x".repeat(100), 10, estimateTokens); // 25 estimated tokens
    expect(pieces.join("")).toBe("x".repeat(100));
    expect(pieces.every((piece) => estimateTokens(piece) <= 10)).toBe(true);
  });
});

describe("chunkDocument", () => {
  it("returns one chunk for a short document, with source and title", () => {
    const chunks = chunkDocument(doc("We are open Monday to Friday."), small);
    expect(chunks).toEqual<Chunk[]>([
      {
        index: 0,
        sourceUrl: "https://site.example/page",
        title: "Page | Site",
        headingPath: [],
        text: "We are open Monday to Friday.",
        tokenCount: 6,
      },
    ]);
  });

  it("returns nothing for empty text", () => {
    expect(chunkDocument(doc("  \n\n "), small)).toEqual([]);
  });

  it("never exceeds maxTokens", () => {
    const text = [
      "# A",
      sentences(20),
      "## B",
      sentences(13),
      "- x\n- y",
      "## C",
      sentences(3),
    ].join("\n\n");
    const chunks = chunkDocument(doc(text), small);
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) expect(chunk.tokenCount).toBeLessThanOrEqual(small.maxTokens);
    expect(chunks.map((chunk) => chunk.index)).toEqual(chunks.map((_, i) => i));
  });

  it("keeps every sentence of the document", () => {
    const text = ["Intro.", "# A", sentences(15, "alpha"), "## B", sentences(9, "beta")].join(
      "\n\n",
    );
    const all = chunkDocument(doc(text), small)
      .map((chunk) => chunk.text)
      .join(" ");
    for (let i = 1; i <= 15; i++) expect(all).toContain(`Sentence ${i} is about alpha ${i}.`);
    for (let i = 1; i <= 9; i++) expect(all).toContain(`Sentence ${i} is about beta ${i}.`);
  });

  it("repeats the end of the previous chunk when a section continues (overlap)", () => {
    const chunks = chunkDocument(doc(["## Long", sentences(12)].join("\n\n")), small);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    const [first, second] = chunks;
    const lastSentenceOfFirst = first?.text.split(". ").at(-1)?.replace(/\.$/, "");
    expect(second?.text.startsWith(`${lastSentenceOfFirst}`)).toBe(true);
    expect(second?.headingPath).toEqual(["Long"]);
  });

  it("doesn't overlap across sections", () => {
    const text = [
      "## Prices",
      sentences(6, "price"),
      "## Insurance",
      sentences(6, "insurance"),
    ].join("\n\n");
    const chunks = chunkDocument(doc(text), small);
    expect(chunks).toHaveLength(2);
    expect(chunks[1]?.text.startsWith("## Insurance")).toBe(true);
    expect(chunks[1]?.text).not.toContain("price");
  });

  it("packs small sections together, with their common heading path", () => {
    const text = [
      "# Services",
      "## Cleaning",
      "Twice a year.",
      "## Whitening",
      "One hour.",
      "## Fillings",
      "Same day.",
    ].join("\n\n");
    const chunks = chunkDocument(doc(text), small);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.headingPath).toEqual(["Services"]);
    expect(chunks[0]?.text).toContain("## Whitening\n\nOne hour.");
  });

  it("uses the section's full path when a chunk sits inside one section", () => {
    const text = ["# Services", "## Prices", sentences(12, "price")].join("\n\n");
    const chunks = chunkDocument(doc(text), small);
    expect(chunks.at(-1)?.headingPath).toEqual(["Services", "Prices"]);
  });

  it("works with the default estimator on a realistic page", () => {
    const paragraph =
      "Our hygienists clean, polish and check for gum disease, and the dentist reviews your X-rays. ";
    const text = [
      "# Services",
      "## Check-ups",
      paragraph.repeat(60),
      "## Prices",
      "Check-up | $120\nWhitening | $350",
    ].join("\n\n");
    const chunks = chunkDocument(doc(text));
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.tokenCount).toBeLessThanOrEqual(800);
    expect(chunks.at(-1)?.text).toContain("Check-up | $120");
  });
});

describe("embeddingInput", () => {
  it("puts the title and heading path before the text", () => {
    expect(
      embeddingInput({
        title: "Services | Maple Dental",
        headingPath: ["Prices"],
        text: "Check-up | $120",
      }),
    ).toBe("Services | Maple Dental > Prices\n\nCheck-up | $120");
    expect(embeddingInput({ title: "", headingPath: [], text: "Just text" })).toBe("Just text");
  });
});

describe("estimateTokens", () => {
  it("estimates about 4 characters per token", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("x".repeat(3200))).toBe(800);
  });
});

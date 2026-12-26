import { estimateTokens, type TokenCounter } from "./tokens";

/**
 * Splits a document into chunks for embedding and retrieval.
 *
 * Why chunk at all: an embedding is one vector for a whole piece of text. Embed a whole
 * page and its vector is an average of everything on it, so it matches no question
 * precisely. Embed single sentences and each one loses its context ("It's $120": what
 * is?). Chunks of a few hundred tokens, cut along the document's own structure, are the
 * usual middle ground, and they also keep the prompt small: we send the model the best
 * few chunks, not whole pages.
 *
 * How:
 *   1. Split the text into sections at "#" heading lines (produced by extract-html), keeping
 *      a heading path such as ["Services", "Prices"].
 *   2. Pack whole sections into chunks up to `maxTokens`, so small neighbouring sections
 *      share a chunk instead of producing many tiny ones.
 *   3. A section that doesn't fit is split recursively: paragraphs → lines → sentences →
 *      words, going smaller only when a piece is still too big.
 *   4. When a section continues into a new chunk, the new chunk starts with the last
 *      sentence(s) of the previous one (overlap), so a fact cut in two appears whole once.
 */

export type ChunkInput = {
  sourceUrl: string | null;
  title: string;
  text: string;
};

export type Chunk = {
  /** Position in the document, from 0. */
  index: number;
  sourceUrl: string | null;
  title: string;
  /** Headings above this chunk, outermost first. [] for text before any heading. */
  headingPath: string[];
  text: string;
  tokenCount: number;
};

export type ChunkOptions = {
  /** Hard cap per chunk (estimated tokens). */
  maxTokens: number;
  /** How much of the previous chunk to repeat when a section continues. */
  overlapTokens: number;
  countTokens: TokenCounter;
};

/** ~800 tokens max with ~100 tokens (12%) overlap; chunks of long sections land at 500–800. */
export const CHUNK_DEFAULTS: ChunkOptions = {
  maxTokens: 800,
  overlapTokens: 100,
  countTokens: estimateTokens,
};

type Section = { path: string[]; blocks: string[] };

const HEADING = /^(#{1,6})\s+(.+)$/;

/** Text → sections at heading lines. The heading line stays as the section's first block. */
export function parseSections(text: string): Section[] {
  const sections: Section[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  let current: Section = { path: [], blocks: [] };
  let paragraph: string[] = [];

  const endParagraph = () => {
    const block = paragraph.join("\n").trim();
    if (block) current.blocks.push(block);
    paragraph = [];
  };

  for (const line of text.split("\n")) {
    const heading = HEADING.exec(line.trim());
    if (heading?.[1] && heading[2]) {
      endParagraph();
      if (current.blocks.length) sections.push(current);
      const level = heading[1].length;
      // A heading closes every open heading at its level or deeper.
      while (stack.length && (stack.at(-1)?.level ?? 0) >= level) stack.pop();
      stack.push({ level, title: heading[2].trim() });
      current = { path: stack.map((entry) => entry.title), blocks: [line.trim()] };
    } else if (line.trim() === "") {
      endParagraph();
    } else {
      paragraph.push(line);
    }
  }
  endParagraph();
  if (current.blocks.length) sections.push(current);
  return sections;
}

const sentenceSegmenter = new Intl.Segmenter("en", { granularity: "sentence" });

function sentences(text: string): string[] {
  return Array.from(sentenceSegmenter.segment(text), (part) => part.segment.trim()).filter(Boolean);
}

/** Ways to cut a piece that's too big, from the most natural to the last resort. */
const SPLITTERS: Array<{ split: (text: string) => string[]; join: string }> = [
  { split: (text) => text.split("\n"), join: "\n" }, // lines (list items, table rows)
  { split: sentences, join: " " },
  { split: (text) => text.split(/\s+/), join: " " }, // words
];

/** Splits one block into pieces that each fit `maxTokens`, cutting as gently as possible. */
export function splitToFit(
  text: string,
  maxTokens: number,
  countTokens: TokenCounter,
  level = 0,
): string[] {
  if (countTokens(text) <= maxTokens) return [text];
  const splitter = SPLITTERS[level];
  if (!splitter) return hardSlice(text, maxTokens, countTokens); // one enormous "word"

  const parts = splitter.split(text).filter((part) => part.trim());
  if (parts.length <= 1) return splitToFit(text, maxTokens, countTokens, level + 1);

  // Greedily pack parts back together; recurse into any part that is too big on its own.
  const pieces: string[] = [];
  let buffer: string[] = [];
  const flush = () => {
    if (buffer.length) pieces.push(buffer.join(splitter.join));
    buffer = [];
  };
  for (const part of parts) {
    if (countTokens(part) > maxTokens) {
      flush();
      pieces.push(...splitToFit(part, maxTokens, countTokens, level + 1));
      continue;
    }
    const candidate = [...buffer, part].join(splitter.join);
    if (buffer.length && countTokens(candidate) > maxTokens) flush();
    buffer.push(part);
  }
  flush();
  return pieces;
}

function hardSlice(text: string, maxTokens: number, countTokens: TokenCounter): string[] {
  const pieces: string[] = [];
  let rest = text;
  while (rest) {
    let size = rest.length;
    while (size > 1 && countTokens(rest.slice(0, size)) > maxTokens) size = Math.floor(size / 2);
    pieces.push(rest.slice(0, size));
    rest = rest.slice(size);
  }
  return pieces;
}

/**
 * The last whole sentences of `pieces`, at most `overlapTokens` long, to repeat at the start
 * of the next chunk. Empty if even the last sentence is longer than that.
 */
function overlapTail(pieces: string[], overlapTokens: number, countTokens: TokenCounter): string {
  const tail: string[] = [];
  let tokens = 0;
  const allSentences = pieces.flatMap((piece) => sentences(piece));
  for (let i = allSentences.length - 1; i >= 0; i--) {
    const sentence = allSentences[i] ?? "";
    const sentenceTokens = countTokens(sentence);
    if (tokens + sentenceTokens > overlapTokens) break;
    tail.unshift(sentence);
    tokens += sentenceTokens;
  }
  return tail.join(" ");
}

function commonPrefix(paths: string[][]): string[] {
  const [first, ...rest] = paths;
  if (!first) return [];
  let length = first.length;
  for (const path of rest) {
    let same = 0;
    while (same < length && same < path.length && path[same] === first[same]) same++;
    length = same;
  }
  return first.slice(0, length);
}

export function chunkDocument(input: ChunkInput, options: Partial<ChunkOptions> = {}): Chunk[] {
  const { maxTokens, overlapTokens, countTokens } = { ...CHUNK_DEFAULTS, ...options };
  const chunks: Chunk[] = [];

  // The chunk being built: its pieces, their tokens, and the heading paths it covers.
  let pieces: string[] = [];
  let tokens = 0;
  let paths: string[][] = [];

  const flush = () => {
    const text = pieces.join("\n\n").trim();
    if (text) {
      chunks.push({
        index: chunks.length,
        sourceUrl: input.sourceUrl,
        title: input.title,
        headingPath: commonPrefix(paths),
        text,
        tokenCount: countTokens(text),
      });
    }
    pieces = [];
    tokens = 0;
    paths = [];
  };

  for (const section of parseSections(input.text)) {
    // A block that has to be split is cut to (max − overlap), so each continuation chunk
    // has room for the overlap in front of its piece. Blocks that fit are left whole.
    const sectionPieces = section.blocks.flatMap((block) =>
      countTokens(block) <= maxTokens
        ? [block]
        : splitToFit(block, Math.max(1, maxTokens - overlapTokens), countTokens),
    );
    const sectionTokens = sectionPieces.reduce((sum, piece) => sum + countTokens(piece), 0);

    // A whole section that doesn't fit next to the current one starts a fresh chunk
    // (no overlap: the previous chunk is a different topic).
    if (pieces.length && tokens + sectionTokens > maxTokens) flush();

    let sectionPiecesInChunk: string[] = [];
    for (const piece of sectionPieces) {
      const pieceTokens = countTokens(piece);
      if (pieces.length && tokens + pieceTokens > maxTokens) {
        // The section continues in a new chunk: carry over its last sentences.
        const room = maxTokens - pieceTokens;
        const tail = overlapTail(sectionPiecesInChunk, Math.min(overlapTokens, room), countTokens);
        flush();
        if (tail && countTokens(tail) + pieceTokens <= maxTokens) {
          pieces.push(tail);
          tokens += countTokens(tail);
        }
        sectionPiecesInChunk = [];
      }
      pieces.push(piece);
      tokens += pieceTokens;
      sectionPiecesInChunk.push(piece);
      if (paths.at(-1) !== section.path) paths.push(section.path);
    }
  }
  flush();
  return chunks;
}

/**
 * The text we embed for a chunk: where it sits ("Services | Maple Dental > Prices"), then
 * the chunk itself. A chunk lifted out of its page loses that context; putting it back
 * moves the chunk's vector toward the questions it actually answers.
 */
export function embeddingInput(chunk: Pick<Chunk, "title" | "headingPath" | "text">): string {
  const header = [chunk.title, ...chunk.headingPath].filter(Boolean).join(" > ");
  return header ? `${header}\n\n${chunk.text}` : chunk.text;
}

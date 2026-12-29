import type { Citation } from "./types";

/**
 * Citations: the model marks claims with "[n]", n being a numbered source in its prompt.
 * After the answer is complete we read those markers back to find which sources it used.
 *
 * Plain-text markers (instead of asking for JSON) keep the answer streamable: the visitor
 * reads it as it's written, and the UI can turn "[2]" into a link as soon as it appears.
 */

/** "[1]", "[1][3]" and "[1, 3]" are markers; "[a]" and "[]" aren't. */
const MARKER = /\[(\d{1,3}(?:\s*,\s*\d{1,3})*)\]/g;

/** Every number cited in `text`, first appearance first, without repeats. */
export function citedNumbers(text: string): number[] {
  const seen = new Set<number>();
  for (const match of text.matchAll(MARKER)) {
    for (const part of match[1]!.split(",")) seen.add(Number(part.trim()));
  }
  return [...seen];
}

/**
 * The sources the answer cited, in order of first citation. Numbers that match no source
 * (the model made one up, or reused an old turn's number) are dropped: a citation the
 * visitor can't follow is worse than none.
 */
export function extractCitations(text: string, sources: readonly Citation[]): Citation[] {
  const byNumber = new Map(sources.map((source) => [source.n, source]));
  return citedNumbers(text).flatMap((n) => byNumber.get(n) ?? []);
}

/**
 * Removes "[n]" markers. Used on earlier answers before re-sending them as history: their
 * numbers pointed at *that* turn's sources, and would mislead the model this turn.
 */
export function stripCitationMarkers(text: string): string {
  return text
    .replace(MARKER, "")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

export type TextSegment = { type: "text"; text: string } | { type: "cite"; numbers: number[] };

/**
 * Splits an answer into plain text and citation markers, so the UI can render "[1][2]" as
 * links. Works on partial text too: a marker still being streamed ("[1") stays plain text
 * until its "]" arrives.
 */
export function splitCitations(text: string): TextSegment[] {
  const segments: TextSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(MARKER)) {
    if (match.index > last) segments.push({ type: "text", text: text.slice(last, match.index) });
    const numbers = match[1]!.split(",").map((part) => Number(part.trim()));
    segments.push({ type: "cite", numbers });
    last = match.index + match[0].length;
  }
  if (last < text.length) segments.push({ type: "text", text: text.slice(last) });
  return segments;
}

/**
 * Cleans text from any source (pasted FAQ, PDF, TXT/MD) before we store it.
 *
 * Retrieval quality depends on clean input: stray whitespace, control characters
 * and inconsistent line endings waste tokens and change embeddings.
 */
export function normalizeText(raw: string): string {
  return (
    raw
      // One canonical form for accented characters (é as one code point, not e + ´),
      // so identical-looking text is byte-identical too.
      .normalize("NFC")
      .replace(/\r\n?/g, "\n")
      // Postgres `text` can't store \0; other control characters are noise.
      // Keep \t (09) and \n (0A).
      .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "")
      .replace(/\u00A0/g, " ") // non-breaking spaces from web pages / PDFs
      .replace(/[ \t]+/g, " ") // runs of spaces/tabs → one space
      .replace(/ *\n */g, "\n") // no spaces around line breaks
      .replace(/\n{3,}/g, "\n\n") // at most one blank line between paragraphs
      .trim()
  );
}

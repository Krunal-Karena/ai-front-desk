import "server-only";
import { extractText } from "unpdf";
import { MIN_TEXT_CHARS } from "./input";
import { normalizeText } from "./text";

/**
 * Uploaded file → clean plain text. We keep only this text (not the file).
 *
 * The file's *content* decides how it's read, not its name or the browser's MIME
 * type (both are trivially faked): a PDF must start with the magic bytes "%PDF-".
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_EXTRACTED_CHARS = 500_000;
export const ACCEPTED_EXTENSIONS = [".pdf", ".txt", ".md", ".markdown"] as const;

export type ExtractResult =
  { ok: true; text: string; format: "pdf" | "text" } | { ok: false; error: string };

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"

export async function extractFileText(bytes: Uint8Array, fileName: string): Promise<ExtractResult> {
  if (bytes.byteLength === 0) return fail("The file is empty.");
  if (bytes.byteLength > MAX_UPLOAD_BYTES) return fail("Files can be at most 5 MB.");

  const extension = fileExtension(fileName);
  let raw: string;
  let format: "pdf" | "text";

  if (startsWith(bytes, PDF_MAGIC)) {
    const pdf = await extractPdfText(bytes);
    if (!pdf.ok) return pdf;
    raw = pdf.text;
    format = "pdf";
  } else if (extension === ".pdf") {
    return fail("This file is named .pdf but isn't a valid PDF.");
  } else if (extension === ".txt" || extension === ".md" || extension === ".markdown") {
    const decoded = decodeUtf8(bytes);
    if (decoded === null) return fail("This file isn't plain UTF-8 text.");
    raw = decoded;
    format = "text";
  } else {
    return fail("Upload a PDF, .txt or .md file.");
  }

  const text = normalizeText(raw);
  if (text.length < MIN_TEXT_CHARS) {
    return fail(
      format === "pdf"
        ? "This PDF has no selectable text. It may be a scanned image; try a text-based PDF."
        : "This file has almost no text.",
    );
  }
  if (text.length > MAX_EXTRACTED_CHARS) {
    return fail("This file has too much text. Split it into smaller files.");
  }
  return { ok: true, text, format };
}

async function extractPdfText(bytes: Uint8Array): Promise<ExtractResult> {
  try {
    // Copy: pdf.js may take ownership of (detach) the buffer it's given.
    const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
    return { ok: true, text, format: "pdf" };
  } catch {
    return fail("We couldn't read this PDF. It may be password-protected or damaged.");
  }
}

/** Strict UTF-8 decode. null for binary data (NUL bytes) or invalid byte sequences. */
function decodeUtf8(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null; // text files don't contain NUL; binaries do
  try {
    // fatal: throw on invalid sequences instead of silently inserting "�".
    // The BOM, if present, is stripped by default.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  return prefix.every((byte, i) => bytes[i] === byte);
}

function fileExtension(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot === -1 ? "" : fileName.slice(dot).toLowerCase();
}

function fail(error: string): ExtractResult {
  return { ok: false, error };
}

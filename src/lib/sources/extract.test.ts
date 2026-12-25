import { describe, expect, it } from "vitest";
import { makePdf } from "../../../test/fixtures/make-pdf";
import { MAX_UPLOAD_BYTES, extractFileText } from "./extract";

const utf8 = (s: string) => new TextEncoder().encode(s);

describe("extractFileText", () => {
  describe("PDF", () => {
    it("extracts and normalizes the text layer", async () => {
      const pdf = makePdf(["Maple Dental opening hours", "Monday to Friday, 9am to 5pm"]);
      const result = await extractFileText(pdf, "hours.pdf");
      expect(result).toMatchObject({ ok: true, format: "pdf" });
      if (result.ok) {
        expect(result.text).toContain("Maple Dental opening hours");
        expect(result.text).toContain("Monday to Friday, 9am to 5pm");
      }
    });

    it("detects a PDF by content even with a misleading name", async () => {
      const pdf = makePdf(["Our cancellation policy is 24 hours notice"]);
      expect(await extractFileText(pdf, "policy.txt")).toMatchObject({ ok: true, format: "pdf" });
    });

    it("explains a PDF with no text layer (scanned)", async () => {
      const result = await extractFileText(makePdf(), "scan.pdf");
      expect(result).toEqual({ ok: false, error: expect.stringMatching(/no selectable text/) });
    });

    it("rejects a .pdf that isn't a PDF", async () => {
      const result = await extractFileText(utf8("just some text pretending"), "fake.pdf");
      expect(result).toEqual({ ok: false, error: expect.stringMatching(/isn't a valid PDF/) });
    });

    it("rejects a damaged PDF without throwing", async () => {
      const broken = utf8("%PDF-1.4\n this is not really a pdf at all, garbage garbage");
      const result = await extractFileText(broken, "broken.pdf");
      expect(result.ok).toBe(false);
    });
  });

  describe("text files", () => {
    it("reads UTF-8 .md and strips a BOM", async () => {
      const result = await extractFileText(
        utf8("\uFEFF# FAQ\r\n\r\nDo you accept walk-ins? Yes."),
        "faq.md",
      );
      expect(result).toEqual({
        ok: true,
        format: "text",
        text: "# FAQ\n\nDo you accept walk-ins? Yes.",
      });
    });

    it("rejects binary content renamed to .txt", async () => {
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
      expect(await extractFileText(png, "image.txt")).toEqual({
        ok: false,
        error: expect.stringMatching(/UTF-8/),
      });
    });

    it("rejects invalid UTF-8 (e.g. Windows-1252 text)", async () => {
      const latin1 = new Uint8Array([...utf8("Caf"), 0xe9, ...utf8(" menu and prices for today")]);
      expect((await extractFileText(latin1, "menu.txt")).ok).toBe(false);
    });
  });

  describe("limits", () => {
    it("rejects empty files", async () => {
      expect(await extractFileText(new Uint8Array(), "a.txt")).toEqual({
        ok: false,
        error: "The file is empty.",
      });
    });

    it("rejects files over 5 MB before parsing", async () => {
      const big = new Uint8Array(MAX_UPLOAD_BYTES + 1).fill(0x61);
      expect(await extractFileText(big, "big.txt")).toEqual({
        ok: false,
        error: expect.stringMatching(/5 MB/),
      });
    });

    it("rejects unsupported types", async () => {
      expect(await extractFileText(utf8("a,b,c\n1,2,3 plus more text"), "data.csv")).toEqual({
        ok: false,
        error: expect.stringMatching(/PDF, .txt or .md/),
      });
    });

    it("rejects files with almost no text", async () => {
      expect((await extractFileText(utf8("hi"), "tiny.txt")).ok).toBe(false);
    });
  });
});

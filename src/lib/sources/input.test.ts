import { describe, expect, it } from "vitest";
import { faqSourceSchema, isBlockedHostname, sourceUrlSchema } from "./input";
import { normalizeText } from "./text";

describe("sourceUrlSchema", () => {
  it.each([
    ["mapledental.example", "https://mapledental.example/"],
    ["https://www.MapleDental.example/services#top", "https://www.mapledental.example/services"],
    ["http://example.com/a?b=1", "http://example.com/a?b=1"],
  ])("accepts %s → %s", (input, expected) => {
    expect(sourceUrlSchema.parse(input)).toBe(expected);
  });

  it.each([
    ["", /Enter a website/],
    ["ftp://example.com", /Only http/],
    ["javascript:alert(1)", /valid web address|Only http/],
    ["https://user:pw@example.com", /username or password/],
    ["https://example.com:8080", /standard web port/],
    // SSRF targets: internal names and IP literals, including encoded forms
    ["http://localhost/admin", /public domain/],
    ["http://127.0.0.1/", /public domain/],
    ["http://169.254.169.254/latest/meta-data/", /public domain/],
    ["http://10.0.0.5/", /public domain/],
    ["http://2130706433/", /public domain/], // decimal form of 127.0.0.1
    ["http://0x7f.1/", /public domain/], // hex form of 127.0.0.1
    ["http://[::1]/", /public domain/],
    ["http://printer.local/", /public domain/],
    ["http://db.internal/", /public domain/],
  ])("rejects %j", (input, message) => {
    const result = sourceUrlSchema.safeParse(input);
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(message);
  });
});

describe("isBlockedHostname", () => {
  it("allows ordinary public domains", () => {
    expect(isBlockedHostname("www.mapledental.com")).toBe(false);
    expect(isBlockedHostname("example.co.uk")).toBe(false);
  });

  it("blocks single-label names and trailing-dot tricks", () => {
    expect(isBlockedHostname("intranet")).toBe(true);
    expect(isBlockedHostname("localhost.")).toBe(true);
  });
});

describe("normalizeText", () => {
  it("normalizes line endings, whitespace and blank lines", () => {
    const raw = "  Hours:\r\n\r\n\r\n\r\nMon\t\t–  Fri   9–5  \r\nSat closed  ";
    expect(normalizeText(raw)).toBe("Hours:\n\nMon – Fri 9–5\nSat closed");
  });

  it("removes NUL and control characters (Postgres can't store \\0)", () => {
    expect(normalizeText("a\u0000b\u0007c")).toBe("abc");
  });

  it("turns non-breaking spaces into normal spaces", () => {
    expect(normalizeText("Call\u00A0us")).toBe("Call us");
  });

  it("unifies Unicode forms (NFC)", () => {
    const decomposed = "Cafe\u0301"; // e + combining accent
    expect(normalizeText(decomposed)).toBe("Café");
    expect(normalizeText(decomposed).length).toBe(4);
  });
});

describe("faqSourceSchema", () => {
  it("normalizes content before checking its length", () => {
    const parsed = faqSourceSchema.parse({
      title: "Common questions",
      content: "Q: Do you take walk-ins?\r\n\r\n\r\nA: Yes, until 4pm.",
    });
    expect(parsed.content).toBe("Q: Do you take walk-ins?\n\nA: Yes, until 4pm.");
  });

  it("rejects content that is only whitespace after cleanup", () => {
    const result = faqSourceSchema.safeParse({
      title: "FAQ",
      content: " \n\n\t " + " ".repeat(50),
    });
    expect(result.success).toBe(false);
  });
});

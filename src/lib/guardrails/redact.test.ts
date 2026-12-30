import { describe, expect, it } from "vitest";
import { passesLuhn, REDACTED, redactSensitive } from "./redact";

describe("passesLuhn", () => {
  it("accepts real test card numbers and rejects a changed digit", () => {
    expect(passesLuhn("4111111111111111")).toBe(true);
    expect(passesLuhn("5555555555554444")).toBe(true);
    expect(passesLuhn("4111111111111112")).toBe(false);
  });
});

describe("redactSensitive", () => {
  it("redacts card numbers, grouped or not", () => {
    expect(redactSensitive("card 4111 1111 1111 1111 thanks")).toBe(`card ${REDACTED} thanks`);
    expect(redactSensitive("4111-1111-1111-1111")).toBe(REDACTED);
    expect(redactSensitive("5555555555554444")).toBe(REDACTED);
  });

  it("redacts SSNs written with dashes or spaces", () => {
    expect(redactSensitive("my ssn is 123-45-6789.")).toBe(`my ssn is ${REDACTED}.`);
    expect(redactSensitive("123 45 6789")).toBe(REDACTED);
  });

  it("leaves phone numbers, dates, times and other numbers alone", () => {
    const text = "Call +1 312 555 0199 or (312) 555-0100 after 2027-01-04 10:30, order 12345678.";
    expect(redactSensitive(text)).toBe(text);
    // 16 digits that fail the checksum: not a card.
    expect(redactSensitive("4111 1111 1111 1112")).toBe("4111 1111 1111 1112");
    // Mixed separators aren't the SSN shape.
    expect(redactSensitive("123-45 6789")).toBe("123-45 6789");
  });
});

/**
 * Redacts identifiers we must never store: US social security numbers and payment card
 * numbers. Applied to free text the model writes into the database (lead notes, handoff
 * reasons), whatever the prompt told the model, because the prompt is a request, not a guarantee.
 *
 * Patterns only catch numbers with a recognizable shape. Health details ("my knee hurts")
 * can't be caught with a regex; task 5.2 adds detection for those. Pure, so unit-tested directly.
 */

export const REDACTED = "[redacted]";

/** 123-45-6789 or 123 45 6789. A bare 9-digit run is too often something else (an order number). */
const SSN = /\b\d{3}([- ])\d{2}\1\d{4}\b/g;

/** 13-19 digits, optionally grouped by single spaces or dashes (4111 1111 1111 1111). */
const CARD_CANDIDATE = /\b\d(?:[ -]?\d){12,18}\b/g;

/**
 * The Luhn checksum every real card number passes. It tells cards apart from most other
 * long numbers (phone numbers with country codes, order ids), so those aren't redacted.
 */
export function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

export function redactSensitive(text: string): string {
  return text
    .replace(CARD_CANDIDATE, (match) => (passesLuhn(match.replace(/\D/g, "")) ? REDACTED : match))
    .replace(SSN, REDACTED);
}

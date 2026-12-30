import { z } from "zod";

/**
 * Contact fields shared by every tool that records a visitor (book_appointment,
 * capture_lead), so both accept exactly the same names, phones and emails.
 */

const phonePattern = /^\+?[\d\s().-]{7,20}$/;

export const contactFields = {
  name: z.string().trim().min(2).max(100).describe("The visitor's full name."),
  phone: z
    .string()
    .trim()
    .regex(phonePattern, { error: "Not a valid phone number" })
    .optional()
    .describe("The visitor's phone number. A phone number or an email is required."),
  email: z
    .email({ error: "Not a valid email address" })
    .optional()
    .describe("The visitor's email address. A phone number or an email is required."),
};

/** Staff need at least one way to reach the visitor: `.refine(hasContact, missingContact)`. */
export function hasContact(input: { phone?: string; email?: string }): boolean {
  return Boolean(input.phone || input.email);
}

export const missingContact = {
  error: "Give a phone number or an email so the business can reach the visitor",
  path: ["phone"],
};

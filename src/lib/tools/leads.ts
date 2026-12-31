import "server-only";
import { z } from "zod";
import { saveConversationLead } from "@/lib/db/leads";
import { redactSensitive } from "@/lib/guardrails/redact";
import { redactForStorage } from "@/lib/guardrails/sensitive";
import { contactFields, hasContact, missingContact } from "./contact";
import { defineTool } from "./types";

/**
 * capture_lead: the model fills in a form (this schema) instead of the business reading
 * the whole chat. That's "structured output through a tool": the JSON Schema tells the
 * model which fields exist, and Zod re-checks whatever it sends before anything is stored.
 */

const noHealthDetails =
  "Never include health details (symptoms, conditions, medications), social security numbers or card numbers.";

export const captureLeadInput = z
  .object({
    ...contactFields,
    intent: z
      .string()
      .trim()
      .min(3)
      .max(200)
      .describe(
        "What the visitor wants, in a few words, e.g. 'quote for a bridal party of 6' or 'call back about new patient visits'.",
      ),
    preferredTime: z
      .string()
      .trim()
      .max(100)
      .optional()
      .describe(
        "When the visitor would like to be contacted or come in, in their words, e.g. 'weekday mornings'.",
      ),
    notes: z
      .string()
      .trim()
      .max(500)
      .optional()
      .describe(`Anything else the staff need to follow up. ${noHealthDetails}`),
  })
  .refine(hasContact, missingContact);

export const captureLeadTool = defineTool({
  name: "capture_lead",
  description: `Saves the visitor's details so the staff can follow up: for a callback, a quote, or a question you couldn't answer. Not for bookings (book_appointment already saves those). Only call it after the visitor has agreed and given their name and a phone number or email. Calling it again in the same chat updates the details. ${noHealthDetails}`,
  inputSchema: captureLeadInput,
  statusLabel: "Saving your details…",
  execute: async (input, context) => {
    // The descriptions ask the model not to record these; redaction makes sure (numbers and
    // health details in the free text, numbers in the name).
    const lead = await saveConversationLead(context.businessId, context.conversationId, {
      name: redactSensitive(input.name),
      phone: input.phone ?? null,
      email: input.email ?? null,
      intent: redactForStorage(input.intent),
      preferredTime: input.preferredTime ? redactForStorage(input.preferredTime) : null,
      notes: input.notes ? redactForStorage(input.notes) : null,
    });
    return {
      saved: true,
      reference: lead.id.slice(0, 8).toUpperCase(),
      name: lead.name,
      followUpBy: [lead.phone && `phone ${lead.phone}`, lead.email && `email ${lead.email}`]
        .filter(Boolean)
        .join(" or "),
    };
  },
});

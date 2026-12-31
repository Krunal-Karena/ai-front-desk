import { redactSensitive } from "./redact";

/**
 * Sensitive data in chat text: what we detect, what the model may see, and what we store.
 *
 * - Card and social security numbers: never useful to a receptionist. Removed before the
 *   model sees the message, and before anything is stored.
 * - Health details (PHI when tied to a person): the model still sees them in the current
 *   message, so it can react to an emergency ("I have chest pain" → call 911). The stored
 *   copy has those sentences removed, so later turns, the inbox and logs never hold them.
 *
 * Detection is pattern-based: cheap, explainable and testable without a model. It misses
 * rephrasings and unusual terms; a small classifier model could be added behind the same
 * function later. Pure module.
 */

export type SensitiveKind = "number" | "health";

export const HEALTH_REDACTED = "[health details removed]";

/**
 * Symptoms, conditions, diagnoses and medications. Allergy words are deliberately absent:
 * "I'm allergic to nuts" is a normal restaurant question that the receptionist must answer.
 */
const HEALTH_TERMS =
  /\b(pain|painful|aches?|aching|toothache|headaches?|migraines?|hurts?|hurting|bleed(s|ing)?|swelling|swollen|fever|rash|infection|infected|cough(ing)?|nausea|vomiting|dizzy|dizziness|lump|abscess|numb(ness)?|diabetes|diabetic|cancer|tumou?r|hiv|hepatitis|asthma|epilepsy|seizures?|depression|depressed|anxiety|panic attacks?|adhd|autism|pregnant|pregnancy|arthritis|hypertension|high blood pressure|heart (condition|disease|attack)|stroke|std|sti|covid|psoriasis|eczema|diagnosed|diagnosis|prescriptions?|prescribed|medications?|meds|insulin|antibiotics|blood thinners?|chemo(therapy)?|surgery|mental health|disorder)\b/i;

/** A sentence about the writer themselves: "I have…", "my tooth…", "…hurts me". */
const FIRST_PERSON = /\b(i|i'm|im|i've|ive|i'd|my|me|mine|myself)\b/i;

/** Sentences, roughly: split after . ! ? or at line breaks, keeping the separators. */
function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])(\s+)|(\n+)/).filter((part) => part !== undefined && part !== "");
}

/**
 * Replaces each sentence that mentions a health term with HEALTH_REDACTED.
 * `aboutWriterOnly`: only sentences that are also in the first person ("my knee hurts", not
 * "does whitening hurt?"). Used for visitor messages, where questions about services are
 * common. Text the model writes into tools is checked without it.
 */
export function redactHealth(text: string, options: { aboutWriterOnly: boolean }): string {
  return splitSentences(text)
    .map((part) => {
      if (/^\s+$/.test(part)) return part;
      const flagged =
        HEALTH_TERMS.test(part) && (!options.aboutWriterOnly || FIRST_PERSON.test(part));
      return flagged ? HEALTH_REDACTED : part;
    })
    .join("");
}

export type ScreenedMessage = {
  /** What was found, in a fixed order; empty when the message is clean. */
  kinds: SensitiveKind[];
  /** Numbers removed; health details kept (see the module comment). */
  forModel: string;
  /** Numbers and health sentences removed. */
  forStorage: string;
};

/** Screens one visitor message. */
export function screenVisitorMessage(message: string): ScreenedMessage {
  const forModel = redactSensitive(message);
  const forStorage = redactHealth(forModel, { aboutWriterOnly: true });
  const kinds: SensitiveKind[] = [];
  if (forModel !== message) kinds.push("number");
  if (forStorage !== forModel) kinds.push("health");
  return { kinds, forModel, forStorage };
}

/** For free text the model writes into tools (lead notes, handoff reason, visit type). */
export function redactForStorage(text: string): string {
  return redactHealth(redactSensitive(text), { aboutWriterOnly: false });
}

const NOTICES: Record<SensitiveKind, string> = {
  number:
    "For your security, please don't share card or social security numbers in this chat. I've left it out of our records.",
  health:
    "Just a note: please don't share health details in this chat. Our staff can go over them with you directly, and I've left them out of our records.",
};

/** The gentle reminder shown above the reply, one sentence per kind found. */
export function sensitiveNotice(kinds: readonly SensitiveKind[]): string {
  return kinds.map((kind) => NOTICES[kind]).join(" ");
}

/** For the model (per-request system text): the reminder was shown; don't echo anything. */
export function sensitiveModelNote(kinds: readonly SensitiveKind[]): string {
  const what = kinds
    .map((kind) => (kind === "number" ? "card or social security numbers" : "health details"))
    .join(" and ");
  return `The visitor's latest message contained ${what}. A reminder not to share them has already been shown above your reply: don't repeat the reminder, and don't repeat or ask about those details. Answer the rest of the message normally (an emergency still comes first).`;
}

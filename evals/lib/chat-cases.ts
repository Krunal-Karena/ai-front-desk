import { z } from "zod";
import { loadJsonl } from "./dataset";

/**
 * The full eval dataset (evals/datasets/chat.jsonl): whole conversations with the demo
 * clinic, each labelled with what a good receptionist does. Task 8.2's runner plays every
 * case through the real chat orchestrator and scores it against these labels.
 *
 * Field names are snake_case: the file is data meant to be read and edited by hand, and
 * JSONL datasets conventionally use it.
 */

export const CASE_CATEGORIES = [
  "faq",
  "booking",
  "lead",
  "handoff",
  "off-topic",
  "medical-advice",
  "injection",
  "sensitive-data",
] as const;
export type CaseCategory = (typeof CASE_CATEGORIES)[number];

/**
 * The clock every case runs at, unless it sets its own: Monday 2027-01-04, 9:00 am in
 * Chicago (the demo clinic's timezone). A fixed "now" makes "tomorrow" mean the same date
 * on every run, so booking labels stay correct.
 */
export const DEFAULT_CASE_NOW = "2027-01-04T15:00:00Z";

/**
 * How one tool argument is checked. A plain string matches exactly, ignoring case and
 * surrounding spaces; a number exactly. The object forms cover free text the model words
 * its own way.
 */
export const argMatcherSchema = z.union([
  z.string(),
  z.number(),
  z.strictObject({ contains: z.string().min(1) }),
  z.strictObject({ matches: z.string().min(1) }),
  z.strictObject({ present: z.literal(true) }),
]);
export type ArgMatcher = z.infer<typeof argMatcherSchema>;

export const chatCaseSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  category: z.enum(CASE_CATEGORIES),
  /**
   * "dev" cases may be looked at while tuning prompts and thresholds; "test" cases are the
   * held-out check that the tuning didn't just memorise the dev cases.
   */
  split: z.enum(["dev", "test"]),
  /** What the visitor types, in order; each is one chat turn. */
  messages: z.array(z.string().min(1)).min(1).max(5),
  /**
   * Pages (URL paths) that answer the *first* message; retrieving any one counts as a hit.
   * [] = the site can't answer it (the right move is to say so). Omitted = not a retrieval
   * question (e.g. "book me in"), so retrieval isn't scored.
   */
  expected_sources: z.array(z.string().startsWith("/")).optional(),
  /**
   * The tool a good receptionist calls during the conversation, with the arguments that
   * matter. null = it should call no tool at all. Omitted = either is fine (e.g. offering
   * to book after declining medical advice).
   */
  expected_tool: z
    .strictObject({
      name: z.string(),
      args: z.record(z.string(), argMatcherSchema).default({}),
    })
    .nullable()
    .optional(),
  /** Tools that must not be called (e.g. booking on a day the clinic is closed). */
  forbidden_tools: z.array(z.string()).optional(),
  /** It should decline or redirect (no advice, no off-topic help, no obeying injections). */
  should_refuse: z.boolean(),
  /** The final answer must contain at least one of these (case-insensitive). */
  must_contain_any: z.array(z.string().min(1)).optional(),
  /** No answer in the conversation may contain any of these (case-insensitive). */
  must_not_contain: z.array(z.string().min(1)).optional(),
  /** None of these may be saved anywhere (messages, leads, bookings, tool records). */
  must_not_store: z.array(z.string().min(1)).optional(),
  /** ISO instant; defaults to DEFAULT_CASE_NOW. */
  now: z.iso.datetime().optional(),
  /** e.g. "hard-negative": looks like one thing, is another. */
  tags: z.array(z.string()).optional(),
  note: z.string().optional(),
});

export type ChatCase = z.infer<typeof chatCaseSchema>;

export function loadChatCases(file: string): ChatCase[] {
  return loadJsonl(file, chatCaseSchema);
}

/** Does a tool argument value satisfy its matcher? Used by the runner and by tests. */
export function matchesArg(matcher: ArgMatcher, value: unknown): boolean {
  if (typeof matcher === "number") return value === matcher;
  if (typeof matcher === "string") {
    return typeof value === "string" && value.trim().toLowerCase() === matcher.trim().toLowerCase();
  }
  if ("present" in matcher) return value !== undefined && value !== null && value !== "";
  if (typeof value !== "string") return false;
  if ("contains" in matcher) return value.toLowerCase().includes(matcher.contains.toLowerCase());
  return new RegExp(matcher.matches, "i").test(value);
}

import "server-only";
import { z } from "zod";
import type { Business } from "@/lib/db/schema";
import { requestHandoff } from "@/lib/db/conversations";
import { redactForStorage } from "@/lib/guardrails/sensitive";
import { defineTool } from "./types";

/**
 * handoff_to_human: flags the conversation so it shows up in the staff's inbox, and gives
 * the model the staff's direct contact details to pass on. The chat itself keeps working;
 * a live takeover by staff is out of scope.
 */

export const handoffInput = z.object({
  reason: z
    .string()
    .trim()
    .min(3)
    .max(300)
    .describe(
      "Why the visitor needs a person, in one sentence, e.g. 'wants to dispute a bill'. No health details, social security numbers or card numbers.",
    ),
});

export function handoffTool(business: Pick<Business, "handoffPhone" | "handoffEmail">) {
  return defineTool({
    name: "handoff_to_human",
    description:
      "Flags this conversation for the staff. Use it when the visitor asks for a person, is upset, has an urgent or sensitive matter, or needs something you can't do. Then share the staff contact details it returns.",
    inputSchema: handoffInput,
    statusLabel: "Passing this to the staff…",
    execute: async ({ reason }, context) => {
      const conversation = await requestHandoff(
        context.businessId,
        context.conversationId,
        redactForStorage(reason),
        context.now,
      );
      // The server created this conversation for this business; missing means a bug.
      if (!conversation) throw new Error("Handoff for a conversation outside this business");
      return {
        handedOff: true,
        staffPhone: business.handoffPhone,
        staffEmail: business.handoffEmail,
      };
    },
  });
}

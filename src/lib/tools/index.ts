import "server-only";
import type { Business } from "@/lib/db/schema";
import { calendarTools } from "./calendar";
import { handoffTool } from "./handoff";
import { captureLeadTool } from "./leads";
import type { ChatTool } from "./types";

export { defineTool, ToolError, type ChatTool, type ToolContext } from "./types";

/**
 * The tools the receptionist may use for this business. The model never gets more than
 * these four: check_availability, book_appointment, capture_lead and handoff_to_human.
 * Each acts only on the conversation's own business, which comes from the ToolContext,
 * never from the model's input.
 */
export function chatTools(business: Business): ChatTool[] {
  return [...calendarTools(business), captureLeadTool, handoffTool(business)];
}

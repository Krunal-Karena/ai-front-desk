import "server-only";
import type { Business } from "@/lib/db/schema";
import { calendarTools } from "./calendar";
import type { ChatTool } from "./types";

export { defineTool, ToolError, type ChatTool, type ToolContext } from "./types";

/**
 * The tools the receptionist may use for this business. The model never gets more than
 * these: check_availability and book_appointment (task 4.2), capture_lead and
 * handoff_to_human (task 4.3). Each acts only on the conversation's own business, which
 * comes from the ToolContext, never from the model's input.
 */
export function chatTools(business: Business): ChatTool[] {
  return [...calendarTools(business)];
}

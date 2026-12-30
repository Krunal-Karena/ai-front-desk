import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { db } from "./client";
import { conversations, leads, type Lead } from "./schema";

/**
 * Lead storage, always scoped by business. Written by the capture_lead tool (business and
 * conversation come from the server's ToolContext) and read by the dashboard inbox (after
 * the page has checked that the signed-in user owns the business).
 */

export type LeadDetails = {
  name: string;
  phone: string | null;
  email: string | null;
  intent: string;
  preferredTime: string | null;
  notes: string | null;
};

/**
 * Saves this conversation's lead: inserts it the first time, then overwrites it with the
 * newer details. One SQL statement (an "upsert": INSERT ... ON CONFLICT DO UPDATE), so two
 * parallel calls can't create two rows the way "look it up, then insert" could.
 */
export async function saveConversationLead(
  businessId: string,
  conversationId: string,
  details: LeadDetails,
): Promise<Lead> {
  const [lead] = await db
    .insert(leads)
    .values({ businessId, conversationId, ...details })
    .onConflictDoUpdate({
      target: leads.conversationId,
      set: { ...details, updatedAt: new Date() },
      // A conversation belongs to one business, but say it anyway: never touch another tenant.
      setWhere: eq(leads.businessId, businessId),
    })
    .returning();
  if (!lead) throw new Error("Lead conflict outside this business");
  return lead;
}

/** The inbox's lead list, newest first. */
export function listLeads(businessId: string, limit = 50) {
  return db
    .select({
      lead: leads,
      // Whether that chat also asked for a human, to show both side by side.
      handoffRequestedAt: conversations.handoffRequestedAt,
    })
    .from(leads)
    .leftJoin(
      conversations,
      and(eq(conversations.id, leads.conversationId), eq(conversations.businessId, businessId)),
    )
    .where(eq(leads.businessId, businessId))
    .orderBy(desc(leads.updatedAt))
    .limit(limit);
}

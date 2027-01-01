import "server-only";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { db } from "./client";
import { getConversation } from "./conversations";
import { conversations, leads, llmCalls, messages } from "./schema";

/**
 * Read-only views of past chats for the owner's dashboard (Conversations tab). Every query
 * is scoped by `businessId`; the pages call requireOwnedBusiness() first, so the business
 * is known to be the signed-in owner's.
 */

export const CONVERSATIONS_PAGE_SIZE = 30;

/**
 * Conversations, most recently active first, with what the list needs to scan them: the
 * visitor's first message, how many they sent, the lead's name, the handoff flag, and the
 * cost so far. `before` pages back: pass the last row's `lastActivityAt`.
 *
 * The per-row numbers are correlated subqueries: each runs once per listed row (at most a
 * page), using the indexes on conversation_id.
 */
export function listConversations(businessId: string, options: { before?: Date } = {}) {
  return db
    .select({
      id: conversations.id,
      startedAt: conversations.createdAt,
      lastActivityAt: conversations.updatedAt,
      handoffRequestedAt: conversations.handoffRequestedAt,
      leadName: leads.name,
      firstMessage: sql<string | null>`(
        select ${messages.content} from ${messages}
        where ${messages.conversationId} = ${conversations.id} and ${messages.role} = 'user'
        order by ${messages.createdAt} limit 1)`,
      visitorMessages: sql<number>`(
        select count(*) from ${messages}
        where ${messages.conversationId} = ${conversations.id} and ${messages.role} = 'user')`.mapWith(
        Number,
      ),
      costUsd: sql<number | null>`(
        select sum(${llmCalls.costUsd}) from ${llmCalls}
        where ${llmCalls.conversationId} = ${conversations.id})`.mapWith(Number),
      unpricedCalls: sql<number>`(
        select count(*) from ${llmCalls}
        where ${llmCalls.conversationId} = ${conversations.id} and ${llmCalls.costUsd} is null)`.mapWith(
        Number,
      ),
    })
    .from(conversations)
    .leftJoin(
      leads,
      and(eq(leads.conversationId, conversations.id), eq(leads.businessId, businessId)),
    )
    .where(
      and(
        eq(conversations.businessId, businessId),
        options.before ? lt(conversations.updatedAt, options.before) : undefined,
      ),
    )
    .orderBy(desc(conversations.updatedAt), desc(conversations.id))
    .limit(CONVERSATIONS_PAGE_SIZE);
}

export type ConversationListRow = Awaited<ReturnType<typeof listConversations>>[number];

/**
 * One conversation for the transcript page: every message (with citations, tool calls and
 * timing), every logged model/embedding call, and the lead it left. Null if the
 * conversation doesn't exist or isn't this business's.
 */
export async function getTranscript(businessId: string, conversationId: string) {
  const conversation = await getConversation(businessId, conversationId);
  if (!conversation) return null;

  const [transcript, calls, [lead]] = await Promise.all([
    db
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), eq(messages.businessId, businessId)))
      .orderBy(asc(messages.createdAt), asc(messages.id)),
    db
      .select()
      .from(llmCalls)
      .where(and(eq(llmCalls.conversationId, conversationId), eq(llmCalls.businessId, businessId)))
      .orderBy(asc(llmCalls.createdAt)),
    db
      .select()
      .from(leads)
      .where(and(eq(leads.conversationId, conversationId), eq(leads.businessId, businessId)))
      .limit(1),
  ]);

  return { conversation, messages: transcript, calls, lead: lead ?? null };
}

export type Transcript = NonNullable<Awaited<ReturnType<typeof getTranscript>>>;

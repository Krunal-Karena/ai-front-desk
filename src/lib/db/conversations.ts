import "server-only";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { PUBLIC_KEY_PATTERN } from "@/lib/business/public-key";
import type { Citation, MessageRole, StoredToolCall } from "@/lib/chat/types";
import { db } from "./client";
import {
  businesses,
  conversations,
  leads,
  messages,
  type Business,
  type Conversation,
} from "./schema";

/**
 * Conversation storage for the public chat endpoint.
 *
 * Widget visitors aren't signed in, so these helpers don't check a user. Instead the
 * business always comes from its public key (looked up here, never taken from the
 * request body as an ID), and every query below includes that `businessId`: a
 * conversation id from another business simply isn't found.
 *
 * listHandoffs is the one dashboard read here; its page checks ownership before calling it.
 */

/** The business a widget key belongs to, or null (unknown or malformed key). */
export async function getBusinessByPublicKey(publicKey: string): Promise<Business | null> {
  if (!PUBLIC_KEY_PATTERN.test(publicKey)) return null;
  const [business] = await db
    .select()
    .from(businesses)
    .where(eq(businesses.publicKey, publicKey))
    .limit(1);
  return business ?? null;
}

export async function startConversation(businessId: string): Promise<Conversation> {
  const [conversation] = await db.insert(conversations).values({ businessId }).returning();
  return conversation!;
}

/** The conversation if it belongs to this business; null otherwise (or for a malformed id). */
export async function getConversation(
  businessId: string,
  conversationId: string,
): Promise<Conversation | null> {
  if (!z.uuid().safeParse(conversationId).success) return null;
  const [conversation] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.businessId, businessId)))
    .limit(1);
  return conversation ?? null;
}

export type NewChatMessage = {
  role: MessageRole;
  content: string;
  citations?: Citation[];
  stopReason?: string | null;
  model?: string | null;
  toolCalls?: StoredToolCall[];
  ttftMs?: number | null;
  latencyMs?: number | null;
};

/** Appends a message and marks the conversation as active now. Returns the message id. */
export async function addMessage(
  businessId: string,
  conversationId: string,
  message: NewChatMessage,
): Promise<string> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(messages)
      .values({ ...message, businessId, conversationId })
      .returning({ id: messages.id });
    await tx
      .update(conversations)
      .set({ updatedAt: new Date() })
      .where(and(eq(conversations.id, conversationId), eq(conversations.businessId, businessId)));
    return row!.id;
  });
}

/** The last `limit` messages, oldest first (the order the model reads them in). */
export async function listRecentMessages(
  businessId: string,
  conversationId: string,
  limit: number,
) {
  const rows = await db
    .select({
      id: messages.id,
      role: messages.role,
      content: messages.content,
      citations: messages.citations,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .where(and(eq(messages.conversationId, conversationId), eq(messages.businessId, businessId)))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit);
  return rows.reverse();
}

/**
 * Flags the conversation for staff (handoff_to_human). Asking again keeps the first time
 * (coalesce) and the latest reason. Returns null if the conversation isn't this business's.
 */
export async function requestHandoff(
  businessId: string,
  conversationId: string,
  reason: string,
  now: Date,
): Promise<Conversation | null> {
  const [conversation] = await db
    .update(conversations)
    .set({
      // Raw sql params skip Drizzle's column mapping, so pass the instant as ISO text.
      handoffRequestedAt: sql`coalesce(${conversations.handoffRequestedAt}, ${now.toISOString()}::timestamptz)`,
      handoffReason: reason,
    })
    .where(and(eq(conversations.id, conversationId), eq(conversations.businessId, businessId)))
    .returning();
  return conversation ?? null;
}

/**
 * The inbox's handoff list, newest first, with the visitor's name when the same chat left
 * a lead. For the dashboard: the page checks the signed-in user owns the business first.
 */
export function listHandoffs(businessId: string, limit = 50) {
  return db
    .select({
      conversationId: conversations.id,
      requestedAt: conversations.handoffRequestedAt,
      reason: conversations.handoffReason,
      lastActivityAt: conversations.updatedAt,
      leadName: leads.name,
    })
    .from(conversations)
    .leftJoin(
      leads,
      and(eq(leads.conversationId, conversations.id), eq(leads.businessId, businessId)),
    )
    .where(
      and(eq(conversations.businessId, businessId), isNotNull(conversations.handoffRequestedAt)),
    )
    .orderBy(desc(conversations.handoffRequestedAt))
    .limit(limit);
}

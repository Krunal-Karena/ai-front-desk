import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { PUBLIC_KEY_PATTERN } from "@/lib/business/public-key";
import type { Citation, MessageRole } from "@/lib/chat/types";
import { db } from "./client";
import { businesses, conversations, messages, type Business, type Conversation } from "./schema";

/**
 * Conversation storage for the public chat endpoint.
 *
 * Widget visitors aren't signed in, so these helpers don't check a user. Instead the
 * business always comes from its public key (looked up here, never taken from the
 * request body as an ID), and every query below includes that `businessId`: a
 * conversation id from another business simply isn't found.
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

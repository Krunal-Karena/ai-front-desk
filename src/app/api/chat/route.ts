import { z } from "zod";
import { CHAT } from "@/lib/chat/config";
import { SSE_HEADERS, toSSEStream } from "@/lib/chat/sse";
import { runChatTurn } from "@/lib/chat/turn";
import { getBusinessByPublicKey, getConversation, startConversation } from "@/lib/db/conversations";

/**
 * POST /api/chat: one visitor message in, the receptionist's answer streamed back as
 * Server-Sent Events (see src/lib/chat/types.ts for the events).
 *
 * Problems we can detect before streaming get a normal HTTP status (400/404); once the
 * stream has started the status is 200, so later failures arrive as an `error` event.
 *
 * Still to come: the Origin allowlist + CORS for the widget (task 6.1) and rate limiting
 * (task 6.2). Until then this endpoint answers any caller that knows a public key.
 */

// Streaming answers can take a while; the platform cuts the function off after this.
export const maxDuration = 60;

const chatRequestSchema = z.object({
  publicKey: z.string().max(100),
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1).max(CHAT.maxMessageChars),
});

export async function POST(request: Request) {
  const body = chatRequestSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json(
      { error: "invalid_request", issues: z.flattenError(body.error).fieldErrors },
      { status: 400 },
    );
  }
  const { publicKey, conversationId, message } = body.data;

  // The business comes from its public key, never from an id in the body.
  const business = await getBusinessByPublicKey(publicKey);
  if (!business) return Response.json({ error: "unknown_key" }, { status: 404 });

  const conversation = conversationId
    ? await getConversation(business.id, conversationId)
    : await startConversation(business.id);
  if (!conversation) return Response.json({ error: "unknown_conversation" }, { status: 404 });

  const events = runChatTurn({
    business,
    conversationId: conversation.id,
    message,
    signal: request.signal,
  });
  return new Response(toSSEStream(events), { headers: SSE_HEADERS });
}

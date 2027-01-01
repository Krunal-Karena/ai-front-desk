import { z } from "zod";
import { env } from "@/env";
import { auth } from "@/lib/auth/auth";
import { CHAT } from "@/lib/chat/config";
import { SSE_HEADERS, toSSEStream } from "@/lib/chat/sse";
import { runChatTurn } from "@/lib/chat/turn";
import { getBusinessByPublicKey, getConversation, startConversation } from "@/lib/db/conversations";
import { getOwnedBusiness } from "@/lib/db/tenant";
import { isSameOrigin } from "@/lib/widget/origins";

/**
 * POST /api/chat: one visitor message in, the receptionist's answer streamed back as
 * Server-Sent Events (see src/lib/chat/types.ts for the events).
 *
 * Problems we can detect before streaming get a normal HTTP status (400/404); once the
 * stream has started the status is 200, so later failures arrive as an `error` event.
 *
 * Callers are our own pages: the dashboard playground and the widget's iframe
 * (/embed/[key]), both on our origin. Another website's script calling this directly is
 * refused; which sites may *show* the widget is enforced on the embed page instead (see
 * src/lib/widget/origins.ts). Rate limiting arrives with task 6.2.
 */

// Streaming answers can take a while; the platform cuts the function off after this.
export const maxDuration = 60;

const chatRequestSchema = z.object({
  publicKey: z.string().max(100),
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1).max(CHAT.maxMessageChars),
  /** Ask for retrieval scores and token/cost details: the owner's playground only. */
  debug: z.boolean().optional(),
});

/**
 * Debug data (scores, excerpts, costs) is only for the business's owner. The session cookie
 * comes along because the playground is on our own site; a widget visitor has none.
 */
async function isOwner(request: Request, businessId: string): Promise<boolean> {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return false;
  return (await getOwnedBusiness(session.user.id, businessId)) !== null;
}

export async function POST(request: Request) {
  if (!isSameOrigin(request.headers.get("origin"), new URL(env.BETTER_AUTH_URL).origin)) {
    return Response.json({ error: "origin_not_allowed" }, { status: 403 });
  }
  const body = chatRequestSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return Response.json(
      { error: "invalid_request", issues: z.flattenError(body.error).fieldErrors },
      { status: 400 },
    );
  }
  const { publicKey, conversationId, message, debug } = body.data;

  // The business comes from its public key, never from an id in the body.
  const business = await getBusinessByPublicKey(publicKey);
  if (!business) return Response.json({ error: "unknown_key" }, { status: 404 });
  if (debug && !(await isOwner(request, business.id))) {
    return Response.json({ error: "debug_requires_owner" }, { status: 403 });
  }

  const conversation = conversationId
    ? await getConversation(business.id, conversationId)
    : await startConversation(business.id);
  if (!conversation) return Response.json({ error: "unknown_conversation" }, { status: 404 });

  const events = runChatTurn({
    business,
    conversationId: conversation.id,
    message,
    signal: request.signal,
    debug,
  });
  return new Response(toSSEStream(events), { headers: SSE_HEADERS });
}

import { z } from "zod";
import { env } from "@/env";
import { auth } from "@/lib/auth/auth";
import { CHAT } from "@/lib/chat/config";
import { SSE_HEADERS, toSSEStream } from "@/lib/chat/sse";
import { runChatTurn } from "@/lib/chat/turn";
import { getBusinessByPublicKey, getConversation, startConversation } from "@/lib/db/conversations";
import { getOwnedBusiness } from "@/lib/db/tenant";
import { checkRateLimits, ipSubject, rateLimitedResponse } from "@/lib/rate-limit/check";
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
 * src/lib/widget/origins.ts).
 *
 * Abuse controls, cheapest first: the per-IP rate limit before the body is even read, a
 * size cap on the raw body, the message length cap in the schema, then per-conversation
 * and per-business limits once we know who's talking (src/lib/rate-limit/limits.ts).
 */

// Streaming answers can take a while; the platform cuts the function off after this.
export const maxDuration = 60;

/**
 * The raw request body, in bytes. A valid request is at most ~2 KB of message plus a few
 * ids, so anything far bigger is refused before JSON.parse spends memory on it.
 */
const MAX_BODY_BYTES = 16 * 1024;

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
  const ipLimit = await checkRateLimits([{ limit: "chatPerIp", subject: ipSubject(request) }]);
  if (!ipLimit.ok) return rateLimitedResponse(ipLimit);

  const raw = await readBody(request);
  if (raw === null) return Response.json({ error: "body_too_large" }, { status: 413 });
  const body = chatRequestSchema.safeParse(parseJson(raw));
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

  const limit = await checkRateLimits([
    { limit: "chatPerConversation", subject: conversation.id },
    { limit: "chatPerBusiness", subject: business.id },
  ]);
  if (!limit.ok) return rateLimitedResponse(limit);

  const events = runChatTurn({
    business,
    conversationId: conversation.id,
    message,
    signal: request.signal,
    debug,
  });
  return new Response(toSSEStream(events), { headers: SSE_HEADERS });
}

/**
 * The body as text, or null if it's over MAX_BODY_BYTES. Content-Length is checked first
 * (cheap), but a client can leave it out or lie, so the text read is measured too.
 */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return null;
  const text = await request.text().catch(() => "");
  return new TextEncoder().encode(text).length > MAX_BODY_BYTES ? null : text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

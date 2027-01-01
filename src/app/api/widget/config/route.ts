import { getBusinessByPublicKey } from "@/lib/db/conversations";
import { checkRateLimits, ipSubject, rateLimitedResponse } from "@/lib/rate-limit/check";
import { corsHeaders, isAllowedOrigin } from "@/lib/widget/origins";

/**
 * GET /api/widget/config?key=pk_…: what widget.js needs before showing the launcher
 * (the business name and the owner's widget look: brand color and corner).
 *
 * Called by widget.js running on the business's own website, so the browser sends that
 * site's `Origin`. We answer (with CORS headers) only if the origin is on the business's
 * allowlist; otherwise 403 with no CORS headers, so the browser hides even the status from
 * the calling script and the loader simply doesn't start.
 *
 * Rate-limited per IP *after* the origin check, so the 429 can carry CORS headers and the
 * loader can tell "slow down" apart from "not allowed".
 *
 * Everything returned is public (it's shown in the widget). Not cached, so a settings
 * change applies at once. The greeting isn't here: the chat page inside the iframe reads
 * it from the database itself.
 */
export async function GET(request: Request) {
  const key = new URL(request.url).searchParams.get("key") ?? "";
  const business = await getBusinessByPublicKey(key);
  if (!business) return Response.json({ error: "unknown_key" }, { status: 404 });

  const origin = request.headers.get("origin");
  if (!isAllowedOrigin(origin, business.allowedOrigins)) {
    return Response.json({ error: "origin_not_allowed" }, { status: 403 });
  }

  const limit = await checkRateLimits([
    { limit: "widgetConfigPerIp", subject: ipSubject(request) },
  ]);
  if (!limit.ok) return rateLimitedResponse(limit, corsHeaders(origin!));

  return Response.json(
    { name: business.name, color: business.widgetColor, position: business.widgetPosition },
    { headers: { ...corsHeaders(origin!), "Cache-Control": "no-store" } },
  );
}

/**
 * CORS preflight. A plain GET doesn't need one, but a browser may still send it (e.g. if a
 * host page's fetch wrapper adds headers). Same rule: allowed origins only.
 */
export async function OPTIONS(request: Request) {
  const key = new URL(request.url).searchParams.get("key") ?? "";
  const business = await getBusinessByPublicKey(key);
  const origin = request.headers.get("origin");
  if (!business || !isAllowedOrigin(origin, business.allowedOrigins)) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, { status: 204, headers: corsHeaders(origin!) });
}

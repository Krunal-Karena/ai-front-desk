import { getBusinessByPublicKey } from "@/lib/db/conversations";
import { corsHeaders, isAllowedOrigin } from "@/lib/widget/origins";

/**
 * GET /api/widget/config?key=pk_…: what widget.js needs before showing the launcher.
 *
 * Called by widget.js running on the business's own website, so the browser sends that
 * site's `Origin`. We answer (with CORS headers) only if the origin is on the business's
 * allowlist; otherwise 403 with no CORS headers, so the browser hides even the status from
 * the calling script and the loader simply doesn't start.
 *
 * Everything returned is public (it's shown in the widget). Not cached, so an allowlist
 * change applies at once. More options (brand color, greeting) arrive with task 6.2.
 */
export async function GET(request: Request) {
  const key = new URL(request.url).searchParams.get("key") ?? "";
  const business = await getBusinessByPublicKey(key);
  if (!business) return Response.json({ error: "unknown_key" }, { status: 404 });

  const origin = request.headers.get("origin");
  if (!isAllowedOrigin(origin, business.allowedOrigins)) {
    return Response.json({ error: "origin_not_allowed" }, { status: 403 });
  }

  return Response.json(
    { name: business.name },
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

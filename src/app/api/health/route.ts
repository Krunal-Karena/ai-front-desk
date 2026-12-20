import { sql } from "drizzle-orm";
import { connection } from "next/server";
import { db } from "@/lib/db/client";

/**
 * GET /api/health: is the app up, can it reach Postgres, is pgvector enabled?
 * Used for local checks now and uptime monitoring after deploy.
 */
export async function GET() {
  // With Cache Components, a GET handler that reads no request data could be
  // prerendered once at build time. This makes it run on every request.
  await connection();

  try {
    const rows = await db.execute<{ version: string }>(
      sql`select extversion as version from pg_extension where extname = 'vector'`,
    );
    const pgvector = rows[0]?.version ?? null;

    if (!pgvector) {
      return Response.json(
        { status: "error", db: "ok", pgvector: "missing — run pnpm db:migrate" },
        { status: 503 },
      );
    }
    return Response.json({ status: "ok", db: "ok", pgvector });
  } catch (error) {
    // Log details on the server; never send DB error text (hosts, users) to the client.
    console.error("[health] database check failed", error);
    return Response.json({ status: "error", db: "unreachable" }, { status: 503 });
  }
}

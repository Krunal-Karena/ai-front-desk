import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/env";
import * as schema from "./schema";

/**
 * One connection pool per server process.
 *
 * Opening a Postgres connection is slow (TCP + TLS + auth), so a pool keeps a few
 * open and reuses them. In dev, Next.js hot-reloads modules on every save; without
 * the globalThis cache each reload would open a new pool and leak connections.
 */
const globalForDb = globalThis as unknown as { pgClient?: postgres.Sql };

const client = globalForDb.pgClient ?? postgres(env.DATABASE_URL, { max: 10 });
if (env.NODE_ENV !== "production") globalForDb.pgClient = client;

export const db = drizzle({ client, schema });

import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { TEST_DATABASE_URL } from "./test-env";

/**
 * Runs once before the "db" test project: creates the test database if needed and
 * applies all migrations, so tests run against the same schema as production.
 * Requires the Docker database to be running (`pnpm db:up`).
 */
export default async function setup() {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);

  // Connect to the default "postgres" database to create the test DB.
  const adminUrl = new URL(TEST_DATABASE_URL);
  adminUrl.pathname = "/postgres";
  const admin = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
  try {
    const existing = await admin`select 1 from pg_database where datname = ${dbName}`;
    if (existing.length === 0) await admin.unsafe(`create database "${dbName}"`);
  } catch (error) {
    throw new Error(
      `Cannot reach the test database. Is Docker running? Try \`pnpm db:up\`.\n${String(error)}`,
    );
  } finally {
    await admin.end();
  }

  const client = postgres(TEST_DATABASE_URL, { max: 1, onnotice: () => {} });
  await migrate(drizzle({ client }), { migrationsFolder: "./drizzle" });
  await client.end();
}

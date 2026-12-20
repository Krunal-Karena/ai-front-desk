import { defineConfig } from "drizzle-kit";
import { parseEnv } from "./src/lib/env/schema";

// drizzle-kit runs outside Next.js, so nothing loads .env for us.
// Node's built-in loader does it; a missing file is fine (CI/Vercel set real env vars).
try {
  process.loadEnvFile();
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const env = parseEnv(process.env);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: env.DATABASE_URL },
  strict: true,
  verbose: true,
});

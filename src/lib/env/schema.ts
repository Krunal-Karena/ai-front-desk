import { z } from "zod";
import { DEFAULT_LLM_EFFORT, DEFAULT_LLM_MODEL, LLM_EFFORTS } from "../llm/config";

/**
 * Every environment variable the server needs, with its rules.
 *
 * TypeScript types disappear at runtime: `process.env.DATABASE_URL` is typed
 * `string | undefined` and nothing stops it from being missing or malformed.
 * Zod checks the real values once, at startup, and gives us a typed object.
 *
 * Add variables here as tasks need them (API keys, auth secret, ...).
 */
export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.url({
    protocol: /^postgres(ql)?$/,
    error: "must be a postgres:// or postgresql:// connection URL",
  }),
  // Signs session cookies. Generate with: openssl rand -base64 32
  BETTER_AUTH_SECRET: z.string().min(32, { error: "must be at least 32 characters" }),
  // Public origin of the app, e.g. http://localhost:3000 (used for cookies and redirects).
  BETTER_AUTH_URL: z.url(),
  // Embeddings (task 2.3). Optional so the app (and `next build`, which runs with
  // NODE_ENV=production) works before you have a key; getEmbeddingProvider() throws a
  // clear error when something tries to embed without it. Blank counts as unset.
  OPENAI_API_KEY: z
    .string()
    .optional()
    .transform((value) => value || undefined),
  // Chat model (task 3.1). Optional like OPENAI_API_KEY: the app starts without it, and a
  // chat call fails with a clear error. Blank counts as unset.
  ANTHROPIC_API_KEY: z
    .string()
    .optional()
    .transform((value) => value || undefined),
  // Which model answers chats, and how hard it thinks. In env so the evals can compare.
  LLM_MODEL: z
    .string()
    .optional()
    .transform((value) => value || DEFAULT_LLM_MODEL),
  LLM_EFFORT: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
      .enum(LLM_EFFORTS, { error: `must be one of ${LLM_EFFORTS.join(", ")}` })
      .default(DEFAULT_LLM_EFFORT),
  ),
  // Protects GET /api/ingest/step (task 2.4); Vercel Cron sends it as a bearer token.
  // Unset → the endpoint refuses every call. Blank counts as unset.
  CRON_SECRET: z
    .string()
    .min(16, { error: "must be at least 16 characters" })
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates a raw env source (normally `process.env`).
 * Throws one readable error listing every problem, so a misconfigured deploy
 * fails immediately instead of later with a confusing database error.
 */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (result.success) return result.data;

  const problems = result.error.issues
    .map((issue) => {
      const name = issue.path.join(".");
      const message = issue.code === "invalid_type" ? "is required" : issue.message;
      return `  - ${name} ${message}`;
    })
    .join("\n");

  throw new Error(
    `Invalid environment variables:\n${problems}\nCopy .env.example to .env and fill it in.`,
  );
}

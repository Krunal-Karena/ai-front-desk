import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { testEnv } from "./test/test-env.ts";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path("./src"),
      "server-only": path("./test/stubs/server-only.ts"),
    },
  },
  test: {
    environment: "node",
    projects: [
      {
        // Pure logic, no database. Fast; runs anywhere.
        extends: true,
        test: {
          name: "unit",
          include: ["src/**/*.test.ts", "evals/**/*.test.ts", "widget/**/*.test.ts"],
          exclude: ["src/**/*.db.test.ts", "evals/**/*.db.test.ts"],
        },
      },
      {
        // Real Postgres (ai_front_desk_test). Needs `pnpm db:up`.
        extends: true,
        test: {
          name: "db",
          include: ["src/**/*.db.test.ts", "evals/**/*.db.test.ts"],
          globalSetup: ["./test/db-global-setup.ts"],
          env: testEnv,
          // Files share one database, so run them one at a time.
          fileParallelism: false,
        },
      },
    ],
  },
});

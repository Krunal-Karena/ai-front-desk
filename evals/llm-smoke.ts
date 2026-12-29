/**
 * One real chat call through the app's LLM layer, streamed to the terminal: a quick check
 * that the API key works and that the provider accepts our request (effort, fallbacks,
 * caching). Logged to llm_calls against the demo business (run `pnpm seed:demo` first).
 *
 *   pnpm llm:smoke                       # default question
 *   pnpm llm:smoke "What are your hours?"
 *
 * Costs a fraction of a cent per run.
 */
import { eq } from "drizzle-orm";
import { env } from "@/env";
import { db } from "@/lib/db/client";
import { businesses } from "@/lib/db/schema";
import { getLLMProvider, LLMError } from "@/lib/llm";
import { withUsageLogging } from "@/lib/llm/logging";
import { DEMO_BUSINESS } from "./lib/demo-site";

async function main() {
  if (!env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set. Add it to .env first.");
    process.exit(1);
  }
  const [business] = await db
    .select({ id: businesses.id })
    .from(businesses)
    .where(eq(businesses.name, DEMO_BUSINESS.name))
    .limit(1);
  if (!business) {
    console.error(`No "${DEMO_BUSINESS.name}" business yet. Run \`pnpm seed:demo\` first.`);
    process.exit(1);
  }

  const question = process.argv[2] ?? "In one sentence: what does a dental hygienist do?";
  const provider = withUsageLogging(getLLMProvider(), { businessId: business.id });
  console.log(`${provider.model} (effort ${env.LLM_EFFORT})\n> ${question}\n`);

  for await (const event of provider.stream({
    system: { stable: "You are a friendly front-desk assistant. Answer briefly." },
    messages: [{ role: "user", content: question }],
  })) {
    if (event.type === "text_delta") process.stdout.write(event.text);
    if (event.type === "fallback")
      console.log(`\n[fallback ${event.fromModel} → ${event.toModel}]`);
    if (event.type === "done") {
      const { usage, timing, stopReason, model } = event.result;
      const cost = usage.costUsd === null ? "unknown" : `$${usage.costUsd.toFixed(5)}`;
      console.log(
        `\n\nstop: ${stopReason} · model: ${model} · tokens in/out: ${usage.inputTokens}/${usage.outputTokens}` +
          ` · cache read: ${usage.cacheReadTokens} · cost: ${cost}` +
          ` · first token: ${timing.ttftMs ?? "-"} ms · total: ${timing.totalMs} ms`,
      );
    }
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof LLMError ? `${error.kind}: ${error.message}` : error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());

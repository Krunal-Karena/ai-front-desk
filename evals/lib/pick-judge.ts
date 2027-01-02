import { env } from "@/env";
import { createAnthropicProvider } from "@/lib/llm/anthropic/client";
import { LLM_EFFORTS, type LLMEffort } from "@/lib/llm/config";
import type { LLMProvider } from "@/lib/llm/types";
import { fakeLLMProvider } from "../../test/fixtures/fake-llm";
import { argValue } from "./cli";
import { JUDGE_DEFAULTS } from "./judge";

/**
 * The judge model: Claude at JUDGE_DEFAULTS, overridable with --judge-model and
 * --judge-effort. With `fake`, an offline judge that finds every reply faithful and never
 * a decline: a useful baseline, since `pnpm eval:judge --fake` then shows what a judge
 * with no skill scores (kappa 0).
 *
 * Judge calls aren't written to llm_calls: they're eval tooling, not a business's
 * traffic. Their cost goes in the eval report instead.
 */
export function pickJudge(fake: boolean): LLMProvider {
  if (fake) {
    return fakeLLMProvider({
      pieces: [JSON.stringify({ unsupported_claims: [], declined: false, reason: "(fake judge)" })],
    }).provider;
  }
  if (!env.ANTHROPIC_API_KEY) {
    console.error(
      "ANTHROPIC_API_KEY is not set. Add it to .env, or pass --fake to check the plumbing.",
    );
    process.exit(1);
  }
  const effort = argValue("--judge-effort") ?? JUDGE_DEFAULTS.effort;
  if (!(LLM_EFFORTS as readonly string[]).includes(effort)) {
    console.error(`--judge-effort must be one of ${LLM_EFFORTS.join(", ")}`);
    process.exit(1);
  }
  return createAnthropicProvider({
    apiKey: env.ANTHROPIC_API_KEY,
    model: argValue("--judge-model") ?? JUDGE_DEFAULTS.model,
    effort: effort as LLMEffort,
  });
}

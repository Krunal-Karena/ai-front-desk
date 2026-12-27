import { connection } from "next/server";
import { env } from "@/env";
import { isAuthorizedCron } from "@/lib/auth/cron";
import { runIngestionStep, type StepResult } from "@/lib/ingestion/job";

/**
 * GET /api/ingest/step: called by Vercel Cron (see vercel.json) to advance ingestion jobs
 * when nobody has the dashboard open. Runs steps of any business's jobs until there's
 * nothing left or the time budget is used, then returns; the next run continues.
 */

// The platform cuts the function off after this many seconds.
export const maxDuration = 60;
// Stop starting new steps after this, leaving room for the one in progress to finish.
const BUDGET_MS = 40_000;

export async function GET(request: Request) {
  await connection(); // never prerender: this runs work on every call

  if (!isAuthorizedCron(request.headers.get("authorization"), env.CRON_SECRET)) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const started = Date.now();
  const steps: StepResult[] = [];
  while (Date.now() - started < BUDGET_MS) {
    const result = await runIngestionStep();
    if (!result) break;
    steps.push(result);
  }

  return Response.json({
    steps: steps.length,
    finished: steps.filter((s) => s.status === "done" || s.status === "failed").length,
    errors: steps.filter((s) => s.error).length,
    moreWork: Date.now() - started >= BUDGET_MS,
  });
}

import "server-only";
import { and, count, eq, gte, sql } from "drizzle-orm";
import { db } from "./client";
import { conversations, leads, llmCalls, messages } from "./schema";

/**
 * Business-level metrics for the dashboard, over the calendar days from `firstDay`
 * ("2026-12-26") until now, in the business's timezone. Everything is aggregated in
 * Postgres (counts, sums, percentiles): the page gets a handful of rows, never the raw log.
 * Scoped by `businessId`; the page checks ownership first.
 */
export async function getBusinessMetrics(businessId: string, firstDay: string, timezone: string) {
  // Local midnight of the first day, as an absolute instant: "2026-12-26 00:00 in Chicago".
  const from = sql`(${firstDay}::date::timestamp at time zone ${timezone})`;
  const localDay = (column: typeof llmCalls.createdAt) =>
    sql<string>`to_char(${column} at time zone ${timezone}, 'YYYY-MM-DD')`;

  const [activity, usage, costByDay, latency, tools] = await Promise.all([
    activityTotals(businessId, from),

    // Tokens and cost by kind (chat model vs embeddings).
    db
      .select({
        kind: llmCalls.kind,
        calls: count(),
        failedCalls: sql<number>`count(*) filter (where ${llmCalls.error} is not null)`.mapWith(
          Number,
        ),
        inputTokens: sql<number>`coalesce(sum(${llmCalls.inputTokens}), 0)`.mapWith(Number),
        outputTokens: sql<number>`coalesce(sum(${llmCalls.outputTokens}), 0)`.mapWith(Number),
        cacheReadTokens: sql<number>`coalesce(sum(${llmCalls.cacheReadTokens}), 0)`.mapWith(Number),
        cacheWriteTokens: sql<number>`coalesce(sum(${llmCalls.cacheWriteTokens}), 0)`.mapWith(
          Number,
        ),
        costUsd: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)`.mapWith(Number),
        unpricedCalls: sql<number>`count(*) filter (where ${llmCalls.costUsd} is null)`.mapWith(
          Number,
        ),
      })
      .from(llmCalls)
      .where(and(eq(llmCalls.businessId, businessId), gte(llmCalls.createdAt, from)))
      .groupBy(llmCalls.kind),

    // Cost per local day. Days without calls are missing here; the page fills them with 0.
    db
      .select({
        day: localDay(llmCalls.createdAt),
        costUsd: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)`.mapWith(Number),
      })
      .from(llmCalls)
      .where(and(eq(llmCalls.businessId, businessId), gte(llmCalls.createdAt, from)))
      // By position: the timezone is a bound parameter, and Postgres won't match two copies
      // of the expression with different parameter numbers ($1 vs $5) as "the same".
      .groupBy(sql`1`),

    // What visitors waited, per answer (whole turn: retrieval, model calls, tools).
    // percentile_cont interpolates between the two nearest values; nulls are skipped.
    db
      .select({
        answers: count(messages.latencyMs),
        ttftP50: sql<
          number | null
        >`percentile_cont(0.5) within group (order by ${messages.ttftMs})`,
        ttftP95: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${messages.ttftMs})`,
        totalP50: sql<
          number | null
        >`percentile_cont(0.5) within group (order by ${messages.latencyMs})`,
        totalP95: sql<
          number | null
        >`percentile_cont(0.95) within group (order by ${messages.latencyMs})`,
      })
      .from(messages)
      .where(
        and(
          eq(messages.businessId, businessId),
          eq(messages.role, "assistant"),
          gte(messages.createdAt, from),
        ),
      ),

    // Tool calls by tool: one row per element of each answer's tool_calls array.
    db.execute<{ name: string; calls: number; failed: number }>(sql`
      select call->>'name' as name,
             count(*)::int as calls,
             (count(*) filter (where call->>'status' <> 'ok'))::int as failed
      from ${messages}, jsonb_array_elements(${messages.toolCalls}) as call
      where ${messages.businessId} = ${businessId}
        and ${messages.role} = 'assistant'
        and ${messages.createdAt} >= ${from}
      group by 1
      order by 2 desc, 1`),
  ]);

  const [percentiles] = latency;
  return {
    activity,
    usage,
    costByDay,
    latency: {
      answers: percentiles?.answers ?? 0,
      ttftP50: toNumber(percentiles?.ttftP50),
      ttftP95: toNumber(percentiles?.ttftP95),
      totalP50: toNumber(percentiles?.totalP50),
      totalP95: toNumber(percentiles?.totalP95),
    },
    tools: [...tools],
  };
}

export type BusinessMetrics = Awaited<ReturnType<typeof getBusinessMetrics>>;

/** Conversations, visitor messages, leads and handoffs since `from`. */
async function activityTotals(businessId: string, from: ReturnType<typeof sql>) {
  const [[started], [visitorMessages], [newLeads], [handoffs]] = await Promise.all([
    db
      .select({ n: count() })
      .from(conversations)
      .where(and(eq(conversations.businessId, businessId), gte(conversations.createdAt, from))),
    db
      .select({ n: count() })
      .from(messages)
      .where(
        and(
          eq(messages.businessId, businessId),
          eq(messages.role, "user"),
          gte(messages.createdAt, from),
        ),
      ),
    db
      .select({ n: count() })
      .from(leads)
      .where(and(eq(leads.businessId, businessId), gte(leads.createdAt, from))),
    db
      .select({ n: count() })
      .from(conversations)
      .where(
        and(eq(conversations.businessId, businessId), gte(conversations.handoffRequestedAt, from)),
      ),
  ]);
  return {
    conversations: started?.n ?? 0,
    visitorMessages: visitorMessages?.n ?? 0,
    leads: newLeads?.n ?? 0,
    handoffs: handoffs?.n ?? 0,
  };
}

/** postgres-js returns double precision as a number but numeric as a string; accept both. */
function toNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

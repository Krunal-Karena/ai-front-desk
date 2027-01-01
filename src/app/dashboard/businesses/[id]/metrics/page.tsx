import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/auth/session";
import { getBusinessMetrics, type BusinessMetrics } from "@/lib/db/metrics";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { formatCount, formatMs, formatPercent, formatUsd } from "@/lib/metrics/format";
import { cacheHitRate, fillDays, lastDays, localDay } from "@/lib/metrics/summary";
import { BusinessTabs } from "../business-tabs";
import { CostPerDayChart, ToolUsageChart } from "./charts";

export const metadata: Metadata = { title: "Metrics · AI Front Desk" };

const RANGES = [7, 30] as const;

/**
 * How the receptionist is doing for this business over the last 7 or 30 days (calendar
 * days in the business's timezone): activity, what it cost, how long visitors waited, and
 * which tools it used. All numbers are aggregated in Postgres (src/lib/db/metrics.ts).
 */
export default function MetricsPage({
  params,
  searchParams,
}: PageProps<"/dashboard/businesses/[id]/metrics">) {
  return (
    <>
      <Link href="/dashboard" className="text-sm text-zinc-500 hover:underline">
        ← All businesses
      </Link>
      <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
        <Metrics params={params} searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function Metrics(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await props.params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const range = (await props.searchParams).days === "30" ? 30 : 7;

  const days = lastDays(localDay(new Date(), business.timezone), range);
  const metrics = await getBusinessMetrics(business.id, days[0]!, business.timezone);
  const costPerDay = fillDays(days, metrics.costByDay, (row) => row.costUsd);
  const base = `/dashboard/businesses/${business.id}/metrics`;

  return (
    <>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="metrics" />

      {/* Filters sit in one row above everything they apply to. */}
      <nav className="flex items-center gap-2 text-sm" aria-label="Time range">
        {RANGES.map((n) => (
          <Link
            key={n}
            href={`${base}?days=${n}`}
            aria-current={n === range ? "page" : undefined}
            className={
              n === range
                ? "rounded-md bg-zinc-900 px-3 py-1 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "rounded-md px-3 py-1 text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900"
            }
          >
            Last {n} days
          </Link>
        ))}
        <span className="text-xs text-zinc-500">
          {days[0]} to {days.at(-1)}, {business.timezone}
        </span>
      </nav>

      <Activity metrics={metrics} />

      <Section
        title="Cost per day"
        hint="Chat model and question embeddings, at the prices in pricing.ts."
      >
        <CostPerDayChart points={costPerDay} />
        <TableView>
          <table className="text-xs">
            <tbody>
              {costPerDay.map((point) => (
                <tr key={point.day}>
                  <td className="pr-4">{point.day}</td>
                  <td className="text-right tabular-nums">{formatUsd(point.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableView>
        <Usage metrics={metrics} />
      </Section>

      <Section
        title="Response time"
        hint={`What visitors waited per answer (whole turn: retrieval, model calls and tools), over ${metrics.latency.answers} ${metrics.latency.answers === 1 ? "answer" : "answers"}. p95: 1 answer in 20 was slower.`}
      >
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Tile label="First word, p50" value={formatMs(metrics.latency.ttftP50)} />
          <Tile label="First word, p95" value={formatMs(metrics.latency.ttftP95)} />
          <Tile label="Complete answer, p50" value={formatMs(metrics.latency.totalP50)} />
          <Tile label="Complete answer, p95" value={formatMs(metrics.latency.totalP95)} />
        </dl>
      </Section>

      <Section title="Tool usage" hint="Calls per tool; failed = refused input or an error.">
        {metrics.tools.length === 0 ? (
          <p className="text-sm text-zinc-500">No tool calls in this period.</p>
        ) : (
          <ToolUsageChart tools={metrics.tools} />
        )}
      </Section>
    </>
  );
}

function Activity({ metrics }: { metrics: BusinessMetrics }) {
  const { activity } = metrics;
  const cost = metrics.usage.reduce((sum, row) => sum + row.costUsd, 0);
  const unpriced = metrics.usage.reduce((sum, row) => sum + row.unpricedCalls, 0);
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
      <Tile label="Conversations" value={formatCount(activity.conversations)} />
      <Tile label="Visitor messages" value={formatCount(activity.visitorMessages)} />
      <Tile label="Leads" value={formatCount(activity.leads)} />
      <Tile label="Asked for a person" value={formatCount(activity.handoffs)} />
      <Tile
        label="Cost"
        value={formatUsd(cost)}
        note={unpriced > 0 ? `plus ${unpriced} calls with no known price` : undefined}
      />
    </dl>
  );
}

/**
 * Where the money went: tokens by kind, because each kind has its own price. Output tokens
 * (including hidden thinking) cost the most per token; cache reads the least.
 */
function Usage({ metrics }: { metrics: BusinessMetrics }) {
  if (metrics.usage.length === 0) return null;
  const chat = metrics.usage.find((row) => row.kind === "chat");
  return (
    <div className="flex flex-col gap-2">
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-zinc-500">
            <tr>
              <Th>Kind</Th>
              <Th right>Calls</Th>
              <Th right>Input</Th>
              <Th right>Cache read</Th>
              <Th right>Cache write</Th>
              <Th right>Output</Th>
              <Th right>Cost</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {metrics.usage.map((row) => (
              <tr key={row.kind}>
                <Td>{row.kind === "chat" ? "Chat model" : "Embeddings"}</Td>
                <Td right>
                  {formatCount(row.calls)}
                  {row.failedCalls > 0 && ` (${row.failedCalls} failed)`}
                </Td>
                <Td right>{formatCount(row.inputTokens)}</Td>
                <Td right>{formatCount(row.cacheReadTokens)}</Td>
                <Td right>{formatCount(row.cacheWriteTokens)}</Td>
                <Td right>{formatCount(row.outputTokens)}</Td>
                <Td right>{formatUsd(row.costUsd)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {chat && (
        <p className="text-xs text-zinc-500">
          Prompt cache hits: {formatPercent(cacheHitRate(chat))} of the chat model&apos;s prompt
          tokens were read from the cache, at a fraction of the input price.
        </p>
      )}
    </div>
  );
}

function Section(props: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div>
        <h2 className="font-medium">{props.title}</h2>
        {props.hint && <p className="text-sm text-zinc-500">{props.hint}</p>}
      </div>
      {props.children}
    </section>
  );
}

function TableView({ children }: { children: ReactNode }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-zinc-500">Show as table</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function Tile(props: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
      <dt className="text-xs text-zinc-500">{props.label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{props.value}</dd>
      {props.note && <dd className="text-xs text-zinc-500">{props.note}</dd>}
    </div>
  );
}

function Th(props: { children: ReactNode; right?: boolean }) {
  return (
    <th className={`px-2 py-1 font-normal ${props.right ? "text-right" : ""}`}>{props.children}</th>
  );
}

function Td(props: { children: ReactNode; right?: boolean }) {
  return (
    <td className={`px-2 py-1 whitespace-nowrap ${props.right ? "text-right tabular-nums" : ""}`}>
      {props.children}
    </td>
  );
}

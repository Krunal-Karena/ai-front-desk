import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { requireUser } from "@/lib/auth/session";
import type { MessageRow } from "@/lib/db/schema";
import { requireOwnedBusiness } from "@/lib/db/tenant";
import { getTranscript, type Transcript } from "@/lib/db/transcripts";
import { formatCount, formatMs, formatPercent, formatUsd, formatWhen } from "@/lib/metrics/format";
import { cacheHitRate, summarizeCalls } from "@/lib/metrics/summary";
import { BusinessTabs } from "../../business-tabs";

export const metadata: Metadata = { title: "Conversation · AI Front Desk" };

/**
 * One conversation as the owner reviews it: what the visitor asked, what the receptionist
 * answered (with sources, tools and timing), and what every model call cost. Stored text is
 * already redacted (cards, SSNs, health details), so this page can show it as is.
 */
export default function ConversationPage({
  params,
}: PageProps<"/dashboard/businesses/[id]/conversations/[conversationId]">) {
  return (
    <Suspense fallback={<p className="text-zinc-500">Loading…</p>}>
      <ConversationView params={params} />
    </Suspense>
  );
}

async function ConversationView(props: {
  params: Promise<{ id: string; conversationId: string }>;
}) {
  const { id, conversationId } = await props.params;
  const user = await requireUser();
  const business = await requireOwnedBusiness(user.id, id);
  const transcript = await getTranscript(business.id, conversationId);
  if (!transcript) notFound();
  const when = (date: Date) => formatWhen(date, business.timezone);
  const { conversation, lead } = transcript;

  return (
    <>
      <Link
        href={`/dashboard/businesses/${business.id}/conversations`}
        className="text-sm text-zinc-500 hover:underline"
      >
        ← All conversations
      </Link>
      <h1 className="text-2xl font-semibold">{business.name}</h1>
      <BusinessTabs businessId={business.id} active="conversations" />

      <section className="flex flex-col gap-1 text-sm">
        <h2 className="text-lg font-medium">
          Chat {conversation.id.slice(0, 8).toUpperCase()}
          {lead && <span className="font-normal text-zinc-500"> with {lead.name}</span>}
        </h2>
        <p className="text-zinc-500">
          Started {when(conversation.createdAt)} · last active {when(conversation.updatedAt)} ·
          times in {business.timezone}
        </p>
        {lead && (
          <p>
            Lead: {[lead.phone, lead.email].filter(Boolean).join(" · ")} · wants {lead.intent}
            {lead.preferredTime && ` · prefers ${lead.preferredTime}`}
          </p>
        )}
        {conversation.handoffRequestedAt && (
          <p className="text-amber-800 dark:text-amber-300">
            Asked for a person {when(conversation.handoffRequestedAt)}: {conversation.handoffReason}
          </p>
        )}
      </section>

      <Totals transcript={transcript} />

      <section className="flex flex-col gap-4">
        {transcript.messages.map((message) =>
          message.role === "user" ? (
            <p
              key={message.id}
              className="max-w-[80%] self-end rounded-2xl rounded-br-sm bg-zinc-900 px-4 py-2 text-sm whitespace-pre-wrap text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              {message.content}
            </p>
          ) : (
            <AssistantMessage key={message.id} message={message} />
          ),
        )}
      </section>

      <Calls transcript={transcript} timezone={business.timezone} />
    </>
  );
}

/** The conversation's totals, from the logged calls (chat model and question embeddings). */
function Totals({ transcript }: { transcript: Transcript }) {
  const totals = summarizeCalls(transcript.calls);
  const answers = transcript.messages.filter((m) => m.role === "assistant").length;
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Tile label="Cost" value={formatUsd(totals.costUsd)} />
      <Tile
        label="Model calls"
        value={String(totals.chatCalls)}
        note={`for ${answers} ${answers === 1 ? "answer" : "answers"}`}
      />
      <Tile
        label="Tokens in / out"
        value={`${formatCount(totals.inputTokens + totals.cacheReadTokens + totals.cacheWriteTokens)} / ${formatCount(totals.outputTokens)}`}
      />
      <Tile label="Prompt cache hits" value={formatPercent(cacheHitRate(totals))} />
    </dl>
  );
}

function AssistantMessage({ message }: { message: MessageRow }) {
  return (
    <div className="flex max-w-[90%] flex-col gap-2 self-start">
      {message.toolCalls.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs">
          {message.toolCalls.map((call, i) => (
            <li key={i}>
              <details className="rounded border border-zinc-200 dark:border-zinc-800">
                <summary className="cursor-pointer px-2 py-1">
                  <span className="font-mono">{call.name}</span>{" "}
                  <span className={call.status === "ok" ? "text-zinc-500" : "text-red-700"}>
                    {call.status === "ok" ? "✓ ok" : `✕ ${call.status}`} · {formatMs(call.ms)}
                  </span>
                </summary>
                <pre className="overflow-x-auto border-t border-zinc-200 px-2 py-1 whitespace-pre-wrap text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
                  in: {JSON.stringify(call.input, null, 2)}
                  {"\n"}out: {JSON.stringify(call.output, null, 2)}
                </pre>
              </details>
            </li>
          ))}
        </ul>
      )}
      <div className="rounded-2xl rounded-bl-sm bg-zinc-100 px-4 py-2 text-sm whitespace-pre-wrap dark:bg-zinc-900">
        {message.content}
      </div>
      {message.citations.length > 0 && (
        <ol className="flex flex-col gap-0.5 text-xs text-zinc-600 dark:text-zinc-400">
          {message.citations.map((citation) => (
            <li key={citation.n}>
              [{citation.n}]{" "}
              {citation.url ? (
                <a href={citation.url} target="_blank" rel="noreferrer" className="underline">
                  {citation.title}
                </a>
              ) : (
                citation.title
              )}
            </li>
          ))}
        </ol>
      )}
      <p className="text-xs text-zinc-500">
        {message.model ?? "unknown model"} · {message.stopReason ?? "no stop reason"} · first word{" "}
        {formatMs(message.ttftMs)} · complete {formatMs(message.latencyMs)}
      </p>
    </div>
  );
}

/** Every logged call, in order: what each one cost and how long it took. */
function Calls({ transcript, timezone }: { transcript: Transcript; timezone: string }) {
  if (transcript.calls.length === 0) return null;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        Model and embedding calls ({transcript.calls.length})
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="text-zinc-500">
            <tr>
              <Th>Time</Th>
              <Th>Kind</Th>
              <Th>Model</Th>
              <Th right>Input</Th>
              <Th right>Cache read</Th>
              <Th right>Cache write</Th>
              <Th right>Output</Th>
              <Th right>Cost</Th>
              <Th right>First token</Th>
              <Th right>Total</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">
            {transcript.calls.map((call) => (
              <tr key={call.id}>
                <Td>{formatWhen(call.createdAt, timezone)}</Td>
                <Td>{call.kind}</Td>
                <Td>
                  {call.servedModel ?? call.model}
                  {call.error && <span className="text-red-700"> · failed: {call.error}</span>}
                </Td>
                <Td right>{formatCount(call.inputTokens)}</Td>
                <Td right>{formatCount(call.cacheReadTokens)}</Td>
                <Td right>{formatCount(call.cacheWriteTokens)}</Td>
                <Td right>{formatCount(call.outputTokens)}</Td>
                <Td right>{formatUsd(call.costUsd)}</Td>
                <Td right>{formatMs(call.ttftMs)}</Td>
                <Td right>{formatMs(call.latencyMs)}</Td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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

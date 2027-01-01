"use client";

import { useEffect, useRef, useState } from "react";
import { ChatComposer, ChatMessages } from "@/components/chat/chat-ui";
import { useChat } from "@/components/chat/use-chat";
import type { DebugRetrieval, DebugToolCall, DebugUsage } from "@/lib/chat/types";

/**
 * The owner's test chat: the same chat as the widget (useChat + the shared chat UI), with
 * debug on, so each answer also shows retrieval scores, tokens, cost and tool calls.
 */
export function Playground({ publicKey }: { publicKey: string }) {
  const { chat, busy, send, stop, reset } = useChat({ publicKey, debug: true });
  const [input, setInput] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [chat]);

  function submit() {
    const message = input.trim();
    if (!message || busy) return;
    setInput("");
    void send(message);
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between text-xs text-zinc-500">
        <span>
          {chat.conversationId ? (
            <>
              Conversation <code>{chat.conversationId.slice(0, 8)}</code>
            </>
          ) : (
            "New conversation"
          )}
        </span>
        <button
          type="button"
          onClick={reset}
          disabled={chat.entries.length === 0}
          className="rounded-md border border-zinc-300 px-2 py-1 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900"
        >
          New conversation
        </button>
      </div>

      <div className="flex min-h-64 flex-col gap-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <ChatMessages
          entries={chat.entries}
          emptyHint={<>Ask what a visitor might ask, e.g. &ldquo;How much is a cleaning?&rdquo;</>}
          renderExtra={(entry) =>
            (entry.retrieval || entry.usage || entry.toolCalls) && (
              <DebugPanel
                retrieval={entry.retrieval}
                usage={entry.usage}
                toolCalls={entry.toolCalls}
              />
            )
          }
        />
        <div ref={bottomRef} />
      </div>

      <ChatComposer value={input} onChange={setInput} onSend={submit} onStop={stop} busy={busy} />
    </section>
  );
}

function DebugPanel({
  retrieval,
  usage,
  toolCalls,
}: {
  retrieval?: DebugRetrieval;
  usage?: DebugUsage;
  toolCalls?: DebugToolCall[];
}) {
  return (
    <details className="rounded-lg border border-zinc-200 text-xs dark:border-zinc-800">
      <summary className="cursor-pointer px-3 py-1.5 text-zinc-500">
        Debug
        {usage && (
          <>
            {" "}
            · {usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens} in /{" "}
            {usage.outputTokens} out · {usage.modelCalls}{" "}
            {usage.modelCalls === 1 ? "model call" : "model calls"} · {formatUsd(usage.costUsd)} ·
            first token {formatMs(usage.ttftMs)} · total {formatMs(usage.totalMs)}
          </>
        )}
      </summary>
      <div className="flex flex-col gap-3 border-t border-zinc-200 p-3 dark:border-zinc-800">
        {usage && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
            <dt className="text-zinc-500">Model</dt>
            <dd>
              <code>{usage.model}</code>
              {usage.model !== usage.requestedModel && (
                <>
                  {" "}
                  (fallback from <code>{usage.requestedModel}</code>)
                </>
              )}
            </dd>
            <dt className="text-zinc-500">Stop reason</dt>
            <dd>
              <code>{usage.stopReason}</code>
            </dd>
            <dt className="text-zinc-500">Model calls</dt>
            <dd>{usage.modelCalls} (totals below cover all of them)</dd>
            <dt className="text-zinc-500">Tokens</dt>
            <dd>
              {usage.inputTokens} input · {usage.cacheReadTokens} cache read ·{" "}
              {usage.cacheWriteTokens} cache write · {usage.outputTokens} output (thinking included)
            </dd>
            <dt className="text-zinc-500">Cost</dt>
            <dd>{formatUsd(usage.costUsd)}</dd>
            <dt className="text-zinc-500">Latency</dt>
            <dd>
              first token {formatMs(usage.ttftMs)} · total {formatMs(usage.totalMs)}
            </dd>
          </dl>
        )}
        {toolCalls && toolCalls.length > 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-zinc-500">
              Tool calls (inputs come from the model, re-checked by the server)
            </p>
            <ol className="flex flex-col gap-1.5">
              {toolCalls.map((call) => (
                <li
                  key={call.callId}
                  className="rounded border border-zinc-200 p-2 dark:border-zinc-800"
                >
                  <p className="flex gap-2">
                    <code>{call.name}</code>
                    <span
                      className={
                        call.isError ? "text-amber-700 dark:text-amber-400" : "text-zinc-500"
                      }
                    >
                      {call.isError ? "error" : "ok"} · {formatMs(call.ms)}
                    </span>
                  </p>
                  <pre className="mt-1 break-all whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">
                    in: {JSON.stringify(call.input)}
                    {"\n"}out: {JSON.stringify(call.output)}
                  </pre>
                </li>
              ))}
            </ol>
          </div>
        )}
        {retrieval && (
          <div className="flex flex-col gap-2">
            <p className="text-zinc-500">
              Retrieval: {retrieval.chunks.filter((c) => c.n !== null).length} of{" "}
              {retrieval.chunks.length} chunks sent (minimum score {retrieval.minScore.toFixed(2)})
              · embedding {retrieval.embeddingTokens} tokens,{" "}
              {formatUsd(retrieval.embeddingCostUsd)}, {formatMs(retrieval.embeddingMs)}
            </p>
            <ol className="flex flex-col gap-1.5">
              {retrieval.chunks.map((chunk, i) => (
                <li
                  key={i}
                  className={`rounded border border-zinc-200 p-2 dark:border-zinc-800 ${chunk.n === null ? "opacity-50" : ""}`}
                >
                  <p className="flex gap-2">
                    <span className="font-mono tabular-nums">{chunk.score.toFixed(3)}</span>
                    <span>{chunk.n === null ? "not sent" : `[${chunk.n}]`}</span>
                    <span className="truncate text-zinc-500">
                      {chunk.url ?? chunk.title}
                      {chunk.headingPath.length > 0 && ` › ${chunk.headingPath.join(" › ")}`}
                    </span>
                  </p>
                  <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">
                    {chunk.content}
                  </p>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </details>
  );
}

function formatUsd(usd: number | null): string {
  if (usd === null) return "cost unknown";
  return `$${usd < 0.01 ? usd.toFixed(5) : usd.toFixed(3)}`;
}

function formatMs(ms: number | null): string {
  if (ms === null) return "n/a";
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

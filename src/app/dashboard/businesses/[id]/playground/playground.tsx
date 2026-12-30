"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { splitCitations } from "@/lib/chat/citations";
import { CHAT } from "@/lib/chat/config";
import { readChatEvents } from "@/lib/chat/sse-client";
import {
  applyEvent,
  EMPTY_CHAT,
  endTurn,
  startTurn,
  type AssistantEntry,
  type ChatState,
} from "@/lib/chat/transcript";
import type { Citation, DebugRetrieval, DebugToolCall, DebugUsage } from "@/lib/chat/types";

/**
 * The owner's test chat. Sends each message to POST /api/chat (with debug on), reads the
 * SSE stream with fetch(), and applies each event to the transcript as it arrives.
 */
export function Playground({ publicKey }: { publicKey: string }) {
  const [chat, setChat] = useState<ChatState>(EMPTY_CHAT);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  // Cancels the request in flight; the server sees the disconnect and stops the model.
  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [chat]);

  async function send(event: FormEvent) {
    event.preventDefault();
    const message = input.trim();
    if (!message || busy) return;

    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setInput("");
    setChat((state) =>
      startTurn(state, message, { user: crypto.randomUUID(), assistant: assistantId }),
    );

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          publicKey,
          conversationId: chat.conversationId ?? undefined,
          message,
          debug: true,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        const code = typeof body === "object" && body && "error" in body ? body.error : null;
        throw new Error(`Request failed (${response.status}${code ? `: ${String(code)}` : ""})`);
      }
      for await (const chatEvent of readChatEvents(response)) {
        setChat((state) => applyEvent(state, assistantId, chatEvent));
      }
      // The stream closed; if no done/error came, the connection dropped mid-answer.
      setChat((state) =>
        endTurn(state, assistantId, { error: "The connection closed before the answer finished." }),
      );
    } catch (error) {
      const outcome = controller.signal.aborted
        ? ({ stopped: true } as const)
        : { error: error instanceof Error ? error.message : "Network error" };
      setChat((state) => endTurn(state, assistantId, outcome));
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }

  function newConversation() {
    abortRef.current?.abort();
    setChat(EMPTY_CHAT);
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
          onClick={newConversation}
          disabled={chat.entries.length === 0}
          className="rounded-md border border-zinc-300 px-2 py-1 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-900"
        >
          New conversation
        </button>
      </div>

      <div className="flex min-h-64 flex-col gap-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        {chat.entries.length === 0 && (
          <p className="m-auto text-sm text-zinc-500">
            Ask what a visitor might ask, e.g. &ldquo;How much is a cleaning?&rdquo;
          </p>
        )}
        {chat.entries.map((entry) =>
          entry.role === "user" ? (
            <p
              key={entry.id}
              className="max-w-[80%] self-end rounded-2xl rounded-br-sm bg-zinc-900 px-4 py-2 text-sm whitespace-pre-wrap text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              {entry.content}
            </p>
          ) : (
            <Answer key={entry.id} entry={entry} />
          ),
        )}
        <div ref={bottomRef} />
      </div>

      <form onSubmit={send} className="flex gap-2">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={CHAT.maxMessageChars}
          placeholder="Type a message…"
          aria-label="Message"
          className="flex-1 rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
        />
        {busy ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium dark:border-zinc-700"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            disabled={!input.trim()}
            className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
          >
            Send
          </button>
        )}
      </form>
    </section>
  );
}

function Answer({ entry }: { entry: AssistantEntry }) {
  const toolRunning = entry.tools.some((tool) => tool.state === "running");
  const waiting = entry.status === "streaming" && entry.content === "" && !toolRunning;
  const showBubble = entry.content !== "" || waiting || entry.status !== "streaming";
  return (
    <div className="flex max-w-[90%] flex-col gap-2 self-start">
      {entry.tools.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-zinc-500">
          {entry.tools.map((tool) => (
            <li key={tool.callId} className="flex items-center gap-1.5">
              {tool.state === "running" ? (
                <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500" />
              ) : tool.state === "done" ? (
                <span aria-label="done">✓</span>
              ) : (
                <span aria-label="failed" className="text-amber-600">
                  !
                </span>
              )}
              {tool.label}
            </li>
          ))}
        </ul>
      )}
      {showBubble && (
        <div className="rounded-2xl rounded-bl-sm bg-zinc-100 px-4 py-2 text-sm whitespace-pre-wrap dark:bg-zinc-900">
          {waiting ? (
            <span className="text-zinc-500">Thinking…</span>
          ) : (
            <AnswerText text={entry.content} sources={entry.sources} />
          )}
          {entry.status === "streaming" && !waiting && (
            <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-zinc-400 align-middle" />
          )}
          {entry.status === "stopped" && <span className="text-zinc-500"> (stopped)</span>}
          {entry.stopReason === "max_tokens" && (
            <span className="text-amber-700 dark:text-amber-400"> (cut off: answer too long)</span>
          )}
        </div>
      )}

      {entry.status === "error" && entry.error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
          {entry.error.message}
        </p>
      )}

      {entry.citations.length > 0 && (
        <ol className="flex flex-col gap-0.5 text-xs text-zinc-600 dark:text-zinc-400">
          {entry.citations.map((citation) => (
            <li key={citation.n}>
              [{citation.n}] <SourceLink citation={citation} />
            </li>
          ))}
        </ol>
      )}

      {(entry.retrieval || entry.usage || entry.toolCalls) && (
        <DebugPanel retrieval={entry.retrieval} usage={entry.usage} toolCalls={entry.toolCalls} />
      )}
    </div>
  );
}

/** The answer with each "[n]" turned into a link to source n. */
function AnswerText({ text, sources }: { text: string; sources: Citation[] }) {
  const byNumber = new Map(sources.map((source) => [source.n, source]));
  return splitCitations(text).map((segment, i) => {
    if (segment.type === "text") return <span key={i}>{segment.text}</span>;
    return (
      <sup key={i} className="mx-0.5">
        {segment.numbers.map((n) => {
          const source = byNumber.get(n);
          const label = `[${n}]`;
          if (!source?.url) return <span key={n}>{label}</span>;
          return (
            <a
              key={n}
              href={source.url}
              target="_blank"
              rel="noreferrer"
              title={source.title}
              className="text-blue-700 hover:underline dark:text-blue-400"
            >
              {label}
            </a>
          );
        })}
      </sup>
    );
  });
}

function SourceLink({ citation }: { citation: Citation }) {
  if (!citation.url) return <span>{citation.title}</span>;
  return (
    <a href={citation.url} target="_blank" rel="noreferrer" className="hover:underline">
      {citation.title}
    </a>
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
                  <pre className="mt-1 overflow-x-auto whitespace-pre-wrap text-zinc-600 dark:text-zinc-400">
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

"use client";

import type { FormEvent, ReactNode } from "react";
import { splitCitations } from "@/lib/chat/citations";
import { CHAT } from "@/lib/chat/config";
import type { AssistantEntry, Entry } from "@/lib/chat/transcript";
import type { Citation } from "@/lib/chat/types";

/**
 * The chat's building blocks, shared by the dashboard playground and the widget's embed
 * page. Presentation only: the state and the network calls live in useChat().
 */

/**
 * The business's brand color for the visitor's bubbles and the Send button (the widget),
 * as inline styles that override the default zinc classes. Values are validated "#rrggbb".
 */
export type Accent = { background: string; color: string };

/** Show how many characters are left once the message is this close to the cap. */
const SHOW_REMAINING_AT = CHAT.maxMessageChars - 200;

export function ChatMessages(props: {
  entries: Entry[];
  emptyHint: ReactNode;
  /** Extra content under an answer (the playground's debug panel). */
  renderExtra?: (entry: AssistantEntry) => ReactNode;
  accent?: Accent;
}) {
  if (props.entries.length === 0) {
    return <p className="m-auto text-center text-sm text-zinc-500">{props.emptyHint}</p>;
  }
  return props.entries.map((entry) =>
    entry.role === "user" ? (
      <p
        key={entry.id}
        style={props.accent}
        className="max-w-[80%] self-end rounded-2xl rounded-br-sm bg-zinc-900 px-4 py-2 text-sm whitespace-pre-wrap text-white dark:bg-zinc-100 dark:text-zinc-900"
      >
        {entry.content}
      </p>
    ) : (
      <Answer key={entry.id} entry={entry}>
        {props.renderExtra?.(entry)}
      </Answer>
    ),
  );
}

/** The message box with Send, or Stop while an answer streams. */
export function ChatComposer(props: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  accent?: Accent;
}) {
  function submit(event: FormEvent) {
    event.preventDefault();
    props.onSend();
  }
  const remaining = CHAT.maxMessageChars - props.value.length;
  return (
    <form onSubmit={submit} className="flex flex-wrap gap-2">
      <input
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        maxLength={CHAT.maxMessageChars}
        placeholder="Type a message…"
        aria-label="Message"
        className="min-w-0 flex-1 rounded-md border border-zinc-300 px-3 py-2 text-sm dark:border-zinc-700 dark:bg-zinc-900"
      />
      {props.busy ? (
        <button
          type="button"
          onClick={props.onStop}
          className="rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium dark:border-zinc-700"
        >
          Stop
        </button>
      ) : (
        <button
          type="submit"
          disabled={!props.value.trim()}
          style={props.accent}
          className="rounded-md bg-zinc-900 px-4 py-2 text-sm font-medium text-white hover:bg-zinc-700 disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900"
        >
          Send
        </button>
      )}
      {props.value.length >= SHOW_REMAINING_AT && (
        <p className="w-full text-xs text-zinc-500" aria-live="polite">
          {remaining} characters left
        </p>
      )}
    </form>
  );
}

/** One receptionist answer: tool chips, the text with [n] links, errors and citations. */
export function Answer({ entry, children }: { entry: AssistantEntry; children?: ReactNode }) {
  const toolRunning = entry.tools.some((tool) => tool.state === "running");
  const waiting = entry.status === "streaming" && entry.content === "" && !toolRunning;
  // No empty bubble above an error that came before any text (e.g. a 429).
  const showBubble =
    entry.content !== "" || waiting || (entry.status !== "streaming" && entry.status !== "error");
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

      {children}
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

"use client";

import { useEffect, useRef, useState } from "react";
import { ChatComposer, ChatMessages, type Accent } from "@/components/chat/chat-ui";
import { useChat } from "@/components/chat/use-chat";

/**
 * The visitor's chat: the playground's chat without debug details, filling the iframe.
 * The conversation is kept in this iframe's sessionStorage, so it survives the visitor
 * moving between pages of the business's site (each page load recreates the iframe).
 * The owner's greeting and brand color come from the business settings.
 */
export function EmbedChat(props: {
  publicKey: string;
  businessName: string;
  greeting: string;
  accent: Accent;
}) {
  const { chat, busy, send, stop, reset } = useChat({
    publicKey: props.publicKey,
    storageKey: `ai-front-desk:chat:${props.publicKey}`,
  });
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
    <main className="flex h-dvh flex-col bg-white text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header style={props.accent} className="flex items-center justify-between px-4 py-3">
        <div>
          <h1 className="text-sm font-semibold">{props.businessName}</h1>
          <p className="text-xs opacity-75">Virtual receptionist (AI)</p>
        </div>
        {chat.entries.length > 0 && (
          <button
            type="button"
            onClick={reset}
            className="rounded-md px-2 py-1 text-xs opacity-75 hover:opacity-100"
          >
            New chat
          </button>
        )}
      </header>

      <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4" aria-live="polite">
        <ChatMessages entries={chat.entries} emptyHint={props.greeting} accent={props.accent} />
        <div ref={bottomRef} />
      </div>

      <div className="border-t border-zinc-200 p-3 dark:border-zinc-800">
        <ChatComposer
          value={input}
          onChange={setInput}
          onSend={submit}
          onStop={stop}
          busy={busy}
          accent={props.accent}
        />
        <p className="mt-2 text-center text-[11px] text-zinc-400">
          AI answers can be wrong. Please don&apos;t share health, card or ID details here.
        </p>
      </div>
    </main>
  );
}

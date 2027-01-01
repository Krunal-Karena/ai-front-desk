"use client";

import { useEffect, useRef, useState } from "react";
import { parseStoredChat, serializeChat } from "@/lib/chat/persist";
import { readChatEvents } from "@/lib/chat/sse-client";
import { applyEvent, EMPTY_CHAT, endTurn, startTurn, type ChatState } from "@/lib/chat/transcript";

/**
 * The chat's client logic, shared by the dashboard playground and the widget's embed page:
 * send a message to POST /api/chat, read the SSE stream with fetch(), and apply each event
 * to the transcript as it arrives.
 *
 * - `debug`: ask for owner-only details (the playground; the server checks the session).
 * - `storageKey`: keep the chat in sessionStorage across page loads (the widget).
 */
export function useChat(options: { publicKey: string; debug?: boolean; storageKey?: string }) {
  const { publicKey, debug = false, storageKey } = options;
  const [chat, setChat] = useState<ChatState>(EMPTY_CHAT);
  const [busy, setBusy] = useState(false);
  const [restored, setRestored] = useState(!storageKey);
  // Cancels the request in flight; the server sees the disconnect and stops the model.
  const abortRef = useRef<AbortController | null>(null);

  // Restore after the first render: the server can't see sessionStorage, so reading it
  // during render would make the server and browser HTML differ (a hydration error).
  useEffect(() => {
    if (!storageKey) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from storage
    setChat(parseStoredChat(window.sessionStorage.getItem(storageKey)));
    setRestored(true);
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || !restored || busy) return;
    window.sessionStorage.setItem(storageKey, serializeChat(chat));
  }, [storageKey, restored, busy, chat]);

  async function send(message: string) {
    if (!message || busy) return;

    const assistantId = crypto.randomUUID();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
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
          debug: debug || undefined,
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

  function stop() {
    abortRef.current?.abort();
  }

  function reset() {
    abortRef.current?.abort();
    setChat(EMPTY_CHAT);
  }

  return { chat, busy, send, stop, reset };
}

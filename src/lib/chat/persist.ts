import { z } from "zod";
import { EMPTY_CHAT, type ChatState, type Entry } from "./transcript";

/**
 * Keeps the widget's chat across page loads of the host site. Each page load recreates the
 * iframe, so without this the visitor would lose the chat when they click a link.
 *
 * It lives in sessionStorage *inside the iframe* (our origin), never in the host page:
 * the host's scripts can't read it. Browsers partition an iframe's storage by the top-level
 * site, so the same widget on two websites keeps two separate chats. sessionStorage ends
 * with the tab, which suits a shared computer at a clinic's front desk.
 *
 * Only finished entries are kept, without owner debug data. Pure: unit-tested.
 */

const citation = z.object({ n: z.number(), title: z.string(), url: z.string().nullable() });

const entrySchema = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), id: z.string(), content: z.string() }),
  z.object({
    role: z.literal("assistant"),
    id: z.string(),
    content: z.string(),
    status: z.enum(["done", "error", "stopped"]),
    sources: z.array(citation),
    citations: z.array(citation),
    tools: z.array(
      z.object({
        callId: z.string(),
        label: z.string(),
        state: z.enum(["running", "done", "failed"]),
      }),
    ),
  }),
]);

const storedChatSchema = z.object({
  conversationId: z.uuid().nullable(),
  entries: z.array(entrySchema).max(200),
});

export function serializeChat(state: ChatState): string {
  const entries: Entry[] = [];
  for (const entry of state.entries) {
    if (entry.role === "user") entries.push(entry);
    else if (entry.status !== "streaming") {
      const { role, id, content, status, sources, citations, tools } = entry;
      entries.push({ role, id, content, status, sources, citations, tools });
    }
  }
  return JSON.stringify({ conversationId: state.conversationId, entries: entries.slice(-200) });
}

/** The stored chat, or an empty one if nothing (or anything unexpected) is stored. */
export function parseStoredChat(raw: string | null): ChatState {
  if (!raw) return EMPTY_CHAT;
  try {
    const parsed = storedChatSchema.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as ChatState) : EMPTY_CHAT;
  } catch {
    return EMPTY_CHAT;
  }
}

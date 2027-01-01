/**
 * What to show a visitor when POST /api/chat refuses a message before streaming.
 * Pure, so the wording is tested; used by useChat().
 */
export function requestErrorMessage(status: number, body: unknown): string {
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const code = typeof record.error === "string" ? record.error : null;

  if (status === 429) {
    const seconds = typeof record.retryAfterSeconds === "number" ? record.retryAfterSeconds : null;
    // A wait of hours means a business-wide limit: no point asking the visitor to wait.
    if (seconds === null || seconds > 60 * 60) {
      return "The chat is unavailable right now. Please try again later or contact the business directly.";
    }
    const wait =
      seconds <= 90
        ? `${seconds} second${seconds === 1 ? "" : "s"}`
        : `about ${Math.ceil(seconds / 60)} minutes`;
    return `Too many messages right now. Please try again in ${wait}.`;
  }
  if (status === 413) return "That message is too long. Please shorten it and try again.";
  return `Request failed (${status}${code ? `: ${code}` : ""})`;
}

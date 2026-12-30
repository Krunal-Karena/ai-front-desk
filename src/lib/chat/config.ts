/** Chat settings in one place, so evals (task 8.x) can tune them. */
export const CHAT = {
  /** Longer messages are rejected before anything is retrieved or paid for. */
  maxMessageChars: 2000,
  /**
   * Earlier messages sent with each turn. The API is stateless, so the whole history is
   * re-sent (and re-billed) every turn; capping it bounds cost and keeps old topics from
   * crowding out the current question.
   */
  historyMessages: 20,
  /**
   * Cap on generated tokens per answer, hidden thinking included. Receptionist answers
   * are short; the cap bounds the cost of a runaway reply.
   */
  maxTokens: 8000,
  /**
   * Model calls per turn: the first, plus one after each round of tool calls. A model can
   * keep asking for tools (a loop, or a confused plan); the cap bounds cost and latency.
   */
  maxModelCalls: 5,
} as const;

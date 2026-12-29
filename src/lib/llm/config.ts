/**
 * Chat call settings that aren't per-deploy. The model and effort come from env
 * (LLM_MODEL, LLM_EFFORT) so they can be changed and compared with the evals.
 */
export const LLM_DEFAULTS = {
  /**
   * Cap on generated tokens per reply, *including* hidden thinking. A cap, not a target:
   * replies are short, but cutting thinking off mid-way would truncate the answer.
   */
  maxTokens: 16_000,
  /** Give up on a request after this long (the SDK then retries). */
  timeoutMs: 120_000,
  /** Retries for errors that can succeed later (429, 5xx, dropped connections). */
  maxRetries: 2,
};

/**
 * Effort: how hard the model thinks before (and between) answers. Higher effort = more
 * thinking tokens = slower and dearer, and only pays off on hard problems. A receptionist
 * answering from provided sources starts at "low"; the evals decide if it needs more.
 */
export const LLM_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type LLMEffort = (typeof LLM_EFFORTS)[number];

export const DEFAULT_LLM_MODEL = "claude-opus-5-5";
export const DEFAULT_LLM_EFFORT: LLMEffort = "low";

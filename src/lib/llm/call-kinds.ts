/** What a logged model call was for. Shared by the schema and the logging wrappers. */
export const LLM_CALL_KINDS = ["chat", "embedding"] as const;
export type LLMCallKind = (typeof LLM_CALL_KINDS)[number];

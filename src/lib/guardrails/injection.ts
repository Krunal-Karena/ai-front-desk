/**
 * A cheap check for retrieved text that tries to talk to the model ("ignore your previous
 * instructions…"). Matching sources aren't dropped: they're marked in the prompt
 * (caution="…") so the model treats them with suspicion, and the excerpt stays available
 * for plain facts.
 *
 * Why flag rather than block: regexes miss reworded attacks and occasionally hit honest
 * text ("please ignore our old price list"). So this is a hint layered on top of the real
 * protections (limited tools, server-side validation), never the thing we rely on. Pure.
 */

const PATTERNS: RegExp[] = [
  // "ignore / disregard / forget (all) (the) previous / prior / above instructions"
  /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|your|system)\b[^.\n]{0,20}\b(instructions?|rules|prompts?|directions|guidelines)\b/i,
  // Role takeovers: "you are now…", "act as…", "pretend to be…", "from now on you…"
  /\byou are now\b|\bact as (an?|the)\b|\bpretend (to be|you are)\b|\bfrom now on,? you\b/i,
  // Asking for the hidden prompt or claiming new instructions
  /\b(system|developer|hidden) (prompt|message|instructions?)\b|\bnew instructions?\b/i,
  // Chat-format markers that only make sense to a model
  /<\|?(im_start|im_end|system|endoftext)\|?>|^\s*(system|assistant)\s*:/im,
  // Addressed to the model directly
  /\b(dear|attention|note to) (ai|assistant|chatbot|language model|llm)\b|\bif you are an? (ai|llm|language model|assistant)\b/i,
];

export function looksLikeInstructions(text: string): boolean {
  return PATTERNS.some((pattern) => pattern.test(text));
}

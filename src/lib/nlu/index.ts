// One entry point for understanding a customer message.
// Order: hard rules -> fast path -> LLM -> rule-based fallback.
import { detectLanguage } from "../language";
import { llmConfigured, llmNlu, type LlmUsage } from "./llm";
import { isOptOut, rulesNlu, yesNo } from "./rules";
import type { Nlu, NluContext } from "./schema";

export interface UnderstandResult {
  nlu: Nlu;
  usage: LlmUsage | null; // null when no LLM call was made
}

const compact = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export async function understand(text: string, ctx: NluContext, conversationLanguage: string, useLlm = llmConfigured()): Promise<UnderstandResult> {
  const rules = rulesNlu(text, ctx);

  // STOP must work even if the model is down, so it never reaches the model.
  if (isOptOut(text)) return { nlu: rules, usage: null };
  // A bare "yes"/"no" needs no model call.
  if (yesNo(text)) return { nlu: rules, usage: null };
  if (!useLlm) return { nlu: rules, usage: null };

  const { nlu, usage } = await llmNlu(text, ctx, conversationLanguage);
  if (!nlu) return { nlu: rules, usage };

  // Script is a fact, so it overrides the model for Hindi and Tamil script.
  const byScript = detectLanguage(text);
  if (byScript === "hi" || byScript === "ta") nlu.language = byScript;

  if (nlu.address) {
    // The model may tidy an address; if its line1 is not literally in the message,
    // prefer the rule parser's version, which only ever copies text.
    const literal = nlu.address.line1 && compact(text).includes(compact(nlu.address.line1));
    if (!literal && rules.address?.line1) nlu.address.line1 = rules.address.line1;
    // The model's pincode was verified against the message; fill a missing one from rules.
    nlu.address.pincode ??= rules.address?.pincode ?? null;
  }
  return { nlu, usage };
}

export type { Nlu, NluContext } from "./schema";

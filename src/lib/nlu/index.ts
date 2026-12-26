// One entry point for understanding a customer message.
// Order: hard rules -> fast path -> LLM -> rule-based fallback.
import { detectLanguage, hasHinglishWords } from "../language";
import { llmConfigured, llmNlu, type LlmUsage } from "./llm";
import { hasNegation, isOptOut, rulesNlu, yesNo } from "./rules";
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
  return { nlu: reconcile(text, nlu, rules), usage };
}

/** Correct the model's form with the facts we can check without a model. */
export function reconcile(text: string, nlu: Nlu, rules: Nlu): Nlu {
  // A "yes" is what turns a proposal into a TMS write, so the model alone may not decide it.
  // Seen on the live model: after "Shall we return it to the seller?", it read "no wait, I
  // want it" as yes. The model's yes stands only if the message has no "no / not / wait" in
  // it and the rule parser does not read it as something else; otherwise the rule parser's
  // reading is used, which at worst makes the agent ask again.
  if (nlu.intent === "yes" && (hasNegation(text) || (rules.intent !== "yes" && rules.intent !== "unclear"))) {
    return rules;
  }

  // Script is a fact, so it overrides the model for Hindi and Tamil script.
  const byScript = detectLanguage(text);
  if (byScript === "hi" || byScript === "ta") nlu.language = byScript;
  // "hi" means Devanagari. Hindi typed in Roman letters ("kal subah bhej do") is answered
  // in Roman letters too, so the customer reads the reply the way they write. A message
  // with no Hindi words (a bare pincode, an address) leaves the language as the model set it.
  else if (nlu.language === "hi" && hasHinglishWords(text)) nlu.language = "hinglish";

  if (nlu.address) {
    // The model may tidy an address; if its line1 is not literally in the message,
    // prefer the rule parser's version, which only ever copies text.
    const literal = nlu.address.line1 && compact(text).includes(compact(nlu.address.line1));
    if (!literal && rules.address?.line1) nlu.address.line1 = rules.address.line1;
    // The model's pincode was verified against the message; fill a missing one from rules.
    nlu.address.pincode ??= rules.address?.pincode ?? null;
  }
  return nlu;
}

export type { Nlu, NluContext } from "./schema";

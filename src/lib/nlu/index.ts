// One entry point for understanding a customer message.
// Order: hard rules -> fast path -> LLM -> rule-based fallback.
import { detectLanguage, hasHinglishWords } from "../language";
import { llmConfigured, llmNlu, type LlmUsage } from "./llm";
import { hasNegation, isOptOut, rulesNlu, yesNo } from "./rules";
import type { Awaiting, Nlu, NluContext } from "./schema";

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
  return { nlu: reconcile(text, nlu, rules, ctx.awaiting), usage };
}

/** Correct the model's form with the facts we can check without a model. */
export function reconcile(text: string, nlu: Nlu, rules: Nlu, awaiting: Awaiting): Nlu {
  // A "yes" to a confirmation is what turns a proposal into a TMS write, so the model alone
  // may not decide it. Seen on the live model: after "Shall we return it to the seller?" it
  // read "no wait, I want it" and "don't return it" as yes.
  if (nlu.intent === "yes" && awaiting === "confirmation") {
    // A reply with "no", "not" or "wait" in it never confirms. It turns the proposal down.
    if (hasNegation(text)) return { language: nlu.language, intent: "no", day: null, slot: null, address: null, questionTopic: null, source: "rules" };
    // If the rule parser reads the message as something else, use its reading. At worst the
    // agent asks again; it never writes on a yes the two readers disagree about.
    if (rules.intent !== "yes" && rules.intent !== "unclear") return rules;
  }

  // Script is a fact, so it overrides the model for Hindi and Tamil script.
  const byScript = detectLanguage(text);
  if (byScript === "hi" || byScript === "ta") nlu.language = byScript;
  // "hi" means Devanagari. Hindi typed in Roman letters ("kal subah bhej do") is answered
  // in Roman letters too, so the customer reads the reply the way they write. A message
  // with no Hindi words (a bare pincode, an address) leaves the language as the model set it.
  else if (nlu.language === "hi" && hasHinglishWords(text)) nlu.language = "hinglish";

  // The form has one intent, and "pay online" must not be lost when the customer also names
  // a day or an address. The rule parser spots payment words reliably; the engine still books
  // the day or address from the same form, and reads everything back before writing.
  if (rules.intent === "prepaid" && ["reschedule", "address", "want_delivery"].includes(nlu.intent) && !hasNegation(text)) nlu.intent = "prepaid";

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

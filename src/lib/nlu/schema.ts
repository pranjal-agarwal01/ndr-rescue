// The "form" every customer message is turned into. The LLM (or the rule-based
// fallback) only fills this form; it never writes the reply and never calls the TMS.
import type { Lang, Slot } from "../types";
import type { DayRequest } from "../time";

export const INTENTS = [
  "reschedule", // wants delivery on some day / slot
  "address", // gives or corrects address details
  "prepaid", // wants to pay online instead of cash
  "refuse", // does not want the order / says they never ordered it
  "want_delivery", // wants the order but gave no day, slot or address yet
  "yes", // agrees with what the agent just asked
  "no", // disagrees with what the agent just asked
  "opt_out", // wants no more messages
  "abuse", // insults or threats with nothing actionable
  "promise_request", // asks for a refund, discount, cashback or free delivery
  "off_topic", // nothing to do with this delivery
  "question", // asks something about this order or delivery
  "human", // wants to talk to a person or be called
  "unclear",
] as const;
export type Intent = (typeof INTENTS)[number];

export const QUESTION_TOPICS = ["amount", "order", "timing", "identity", "other"] as const;
export type QuestionTopic = (typeof QUESTION_TOPICS)[number];

export interface AddressParts {
  line1: string | null;
  landmark: string | null;
  city: string | null;
  pincode: string | null;
}

export interface Nlu {
  language: Lang | null;
  intent: Intent;
  day: DayRequest | null;
  slot: Slot | null;
  address: AddressParts | null;
  questionTopic: QuestionTopic | null;
  source: "rules" | "llm" | "fast";
}

/** What the agent's last message was waiting for. Gives short replies like "evening" their meaning. */
export type Awaiting = "none" | "confirmation" | "day" | "slot" | "day_and_slot" | "address" | "pincode" | "landmark" | "choice";

export interface NluContext {
  reasonCode: string;
  awaiting: Awaiting;
  today: string; // IST date, YYYY-MM-DD
  customerName?: string;
}

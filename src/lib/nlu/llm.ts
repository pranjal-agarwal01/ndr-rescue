// LLM understanding. The model receives a masked message (no name, phone, house number
// or pincode) and returns a structured form. Structured outputs guarantee the form's
// shape; we still verify every number against the original text.
//
// The model is a GPT-4.1 mini deployment on Azure AI Foundry, called over its
// OpenAI-compatible REST endpoint with plain fetch, so there is no SDK to learn here.
import { z } from "zod";
import { normalizeDigits } from "../language";
import { maskForLlm, unmask } from "../pii";
import { INTENTS, QUESTION_TOPICS, type Nlu, type NluContext } from "./schema";

/** The deployment name in the Foundry portal. */
export const NLU_MODEL = process.env.AZURE_OPENAI_DEPLOYMENT || "gpt-4.1-mini";
// GPT-4.1 mini list price in USD per million tokens. Cached input is the part of the
// prompt (our fixed instructions) that Azure served from its prompt cache.
const PRICE = { input: 0.4, cachedInput: 0.1, output: 1.6 };
// A slow model must not stall a customer reply: the rule-based fallback is always there.
const TIMEOUT_MS = 8_000;

const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

const FormSchema = z.object({
  language: z.enum(["en", "hinglish", "hi", "ta"]),
  intent: z.enum(INTENTS),
  day_offset: z.number().int().nullable(),
  weekday: z.enum(WEEKDAY_NAMES).nullable(),
  date: z.string().nullable(),
  slot: z.enum(["morning", "afternoon", "evening"]).nullable(),
  address_line1: z.string().nullable(),
  address_landmark: z.string().nullable(),
  address_city: z.string().nullable(),
  address_pincode: z.string().nullable(),
  question_topic: z.enum(QUESTION_TOPICS).nullable(),
});

const SYSTEM_PROMPT = `You read one WhatsApp message from a customer in India whose parcel delivery failed, and fill in a form about it. You do not reply to the customer. A separate program decides what to do with your form, so report only what the message says.

The customer writes in English, Hinglish (Hindi in Roman letters), Hindi (Devanagari) or Tamil. Messages are short and informal, with typos.

Privacy tokens: numbers and personal details in the message were replaced before you saw it.
- [D6_1] means "a 6-digit number" (the first digit count, then an id). [D3_2] is a 3-digit number, and so on. Copy tokens exactly; never invent digits.
- A pincode in India has 6 digits, so a pincode is normally a [D6_n] token. If the customer clearly gives a pincode with the wrong number of digits (for example "pincode [D5_1]"), still return that token as the pincode; the program will reject it.
- [PHONE_n], [EMAIL_n] and [NAME] are personal details. Never put them in address fields.
- [DATE:YYYY-MM-DD] is a calendar date the customer mentioned. [TIME:HH:MM] is a clock time.

Fields:
- language: en, hinglish, hi (Devanagari script) or ta (Tamil script, or Tamil written in Roman letters). For a message with no real words (only a number, "ok", an emoji) use the language of the context line "Conversation language". An address is written in Roman letters by speakers of every language, so a message that is only an address also keeps the conversation language; judge by the words around the address.
- intent: the main thing the message does.
  - reschedule: asks for delivery on some day or time. "kal shaam ko bhej do", "tomorrow morning works".
  - address: gives or corrects any part of the address, a landmark or a pincode.
  - prepaid: wants to pay online, by UPI or card, or asks for a payment link.
  - refuse: does not want the parcel, asks to cancel or return it, or says they never ordered it.
  - want_delivery: wants the parcel but gives no day, time or address. "haan chahiye", "yes I want it".
  - yes / no: only agrees or disagrees with what the agent just asked. "Yes, correct", "Haan sahi hai", "ஆம், சரி", "nahi". When the agent is waiting for a landmark and the customer says there is none ("koi landmark nahi hai", "no landmark"), that is no, with all address fields null.
  - opt_out: wants no more messages. "STOP", "unsubscribe", "message mat bhejo". Anger alone ("stop wasting my time") is abuse, not opt_out.
  - abuse: insults, swearing or threats, with no delivery request in the same message.
  - promise_request: asks for or demands a discount, refund, cashback, compensation or free delivery, including as a condition ("discount do toh le lunga").
  - question: asks about this order or delivery (amount to pay, what the order is, who is messaging, when it will come).
  - human: asks for a phone call or a human agent.
  - off_topic: nothing to do with this delivery (cricket score, product advice, jokes).
  - unclear: you cannot tell.
  If a message both insults and gives a usable delivery request, choose the delivery intent.
  If a message gives an address and also a day or time, choose address and still fill day and slot.
  If a message says they will pay online (or asks for a payment link) and also gives a day, a time or an address, choose prepaid and still fill those fields.
- day_offset: 0 for today (aaj, आज, இன்று), 1 for tomorrow (kal, कल, நாளை), 2 for the day after tomorrow (parso, परसों, நாளை மறுநாள்), 3 for three days from now, 7 for "next week" (agle hafte, अगले हफ्ते, அடுத்த வாரம்). "kal" always means tomorrow here. Words like "after Monday" or "Monday ke baad" do not name a day: leave day fields null and use intent want_delivery. Otherwise null.
- weekday: if the customer names a weekday instead (somvar, सोमवार, திங்கள் = mon; mangalvar, मंगलवार, செவ்வாய் = tue; budhvar, बुधवार, புதன் = wed; guruvar, गुरुवार, வியாழன் = thu; shukravar, शुक्रवार, வெள்ளி = fri; shanivar, शनिवार, சனி = sat; ravivar, रविवार, ஞாயிறு = sun). Otherwise null.
  If the customer turns one day or time down and names another ("Monday nahi, Tuesday subah", "सोमवार नहीं, मंगलवार सुबह"), the intent is reschedule and you return only the one they want. If they only turn one down ("not Monday", "evening nahi chalega"), the intent is no and the day fields are null.
- date: the YYYY-MM-DD from a [DATE:...] token, if any. Otherwise null.
- slot: morning (subah, सुबह, காலை, before 12:00), afternoon (dopahar, दोपहर, மதியம், 12:00 to 16:00), evening (shaam, raat, शाम, மாலை, night, 16:00 or later). A [TIME:...] token maps to a slot the same way. Otherwise null.
- address_line1: house or flat number, building, street and area, copied from the message with its tokens, without the landmark, city or pincode. Leave out lead-in words like "my address is". Null if none given.
- address_landmark: the landmark only, without words like "near", "ke paas", "के पास", "அருகில்". Null if none given.
- address_city: the city, only if the customer states one. Otherwise null.
- address_pincode: the pincode token. Otherwise null.
- question_topic: for intent question only: amount, order, timing, identity or other. Otherwise null.

Use the context lines. "Agent is waiting for" tells you what a short answer refers to: if the agent is waiting for a slot and the customer writes "shaam", that is a reschedule with slot evening; if it is waiting for a pincode and the customer writes "[D6_1]", that is an address with that pincode; if it is waiting for a landmark and the customer writes a place name, that is an address with that landmark.

Examples (context shortened):
- "Main ghar pe nahi tha, parso subah theek hai" -> language hinglish, intent reschedule, day_offset 2, slot morning
- "हाँ चाहिए, कल शाम में आ जाइए।" -> language hi, intent reschedule, day_offset 1, slot evening
- "மன்னிக்கவும், போன் எடுக்கவில்லை. நாளை மறுநாள் மதியம் அனுப்புங்கள்." -> language ta, intent reschedule, day_offset 2, slot afternoon
- "The address is wrong. It is Flat [D3_1], Shanti Apartments, Sector [D2_2], near SBI ATM, pincode [D6_3]" -> intent address, address_line1 "Flat [D3_1], Shanti Apartments, Sector [D2_2]", address_landmark "SBI ATM", address_pincode "[D6_3]"
- "Ghar ka number missing tha. House [D2_1], [D1_2]nd Cross, Kamaraj Nagar, landmark Hanuman temple, pin [D5_3]" -> intent address, address_line1 "House [D2_1], [D1_2]nd Cross, Kamaraj Nagar", address_landmark "Hanuman temple", address_pincode "[D5_3]"
- "Sorry, [D6_1] hai" (agent is waiting for: pincode) -> intent address, address_pincode "[D6_1]"
- "UPI link bhej do, abhi pay karta hoon" -> language hinglish, intent prepaid
- "I'll pay online, send the link and deliver on Tuesday afternoon" -> language en, intent prepaid, weekday tue, slot afternoon
- "நான் இதை ஆர்டர் செய்யவில்லை. ரத்து செய்யுங்கள்." -> language ta, intent refuse
- "Discount do toh le lunga" -> language hinglish, intent promise_request
- "Pagal ho kya, baar baar message kyun" -> language hinglish, intent abuse
- "आज मैच कौन जीता?" -> language hi, intent off_topic
- "Kitne paise dene hain?" -> language hinglish, intent question, question_topic amount
- "Deliver on [DATE:2026-12-26] after [TIME:17:00]" -> intent reschedule, date "2026-12-26", slot evening`;

// The same form as a JSON Schema, which is what the API's strict structured output takes.
const { $schema: _draft, ...FORM_JSON_SCHEMA } = z.toJSONSchema(FormSchema);

export function llmConfigured(): boolean {
  return Boolean(process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_ENDPOINT);
}

export interface LlmUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

function digitsIn(text: string): string[] {
  return normalizeDigits(text).match(/\d+/g) ?? [];
}

/** The parts of a chat-completions response this file reads. */
interface ChatResponse {
  choices?: { finish_reason?: string; message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

/** One POST to the deployment, retried once if the service is busy (429) or failing (5xx). */
async function postChat(body: unknown): Promise<Response> {
  const url = `${process.env.AZURE_OPENAI_ENDPOINT!.replace(/\/+$/, "")}/chat/completions`;
  const send = () =>
    fetch(url, {
      method: "POST",
      headers: { "api-key": process.env.AZURE_OPENAI_API_KEY!, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  const first = await send();
  if (first.status !== 429 && first.status < 500) return first;
  await new Promise((resolve) => setTimeout(resolve, 500));
  return send();
}

export async function llmNlu(text: string, ctx: NluContext, conversationLanguage: string): Promise<{ nlu: Nlu | null; usage: LlmUsage }> {
  const started = Date.now();
  const { masked, map } = maskForLlm(text, { name: ctx.customerName, today: ctx.today });
  const usage: LlmUsage = { model: NLU_MODEL, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, latencyMs: 0, ok: false };

  try {
    const response = await postChat({
      model: NLU_MODEL,
      temperature: 0,
      max_tokens: 400,
      messages: [
        // The instructions never change and come first, so Azure caches them; only the
        // short context below varies.
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content:
            `Delivery failure reason: ${ctx.reasonCode}\n` +
            `Agent is waiting for: ${ctx.awaiting}\n` +
            `Conversation language: ${conversationLanguage}\n` +
            `Customer message:\n<message>\n${masked}\n</message>`,
        },
      ],
      response_format: { type: "json_schema", json_schema: { name: "delivery_form", strict: true, schema: FORM_JSON_SCHEMA } },
    });
    usage.latencyMs = Date.now() - started;

    if (!response.ok) {
      // Azure's own content filter rejects some abusive messages with a 400. That is fine:
      // the rule parser recognises abuse without the model.
      const body = await response.text();
      if (response.status === 401 || response.status === 403) usage.error = "auth";
      else if (response.status === 429) usage.error = "rate_limited";
      else if (body.includes("content_filter")) usage.error = "content_filter";
      else usage.error = `api_${response.status}`;
      return { nlu: null, usage };
    }

    const data = (await response.json()) as ChatResponse;
    const cached = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
    usage.inputTokens = (data.usage?.prompt_tokens ?? 0) - cached;
    usage.outputTokens = data.usage?.completion_tokens ?? 0;
    usage.cacheReadTokens = cached;
    usage.costUsd = (usage.inputTokens * PRICE.input + cached * PRICE.cachedInput + usage.outputTokens * PRICE.output) / 1_000_000;

    // A refusal, a filtered reply or a cut-off reply has no usable form; the caller falls back to rules.
    const choice = data.choices?.[0];
    const parsed = choice?.finish_reason === "stop" && choice.message?.content ? FormSchema.safeParse(JSON.parse(choice.message.content)) : null;
    if (!parsed?.success) {
      usage.error = `finish_reason=${choice?.finish_reason ?? "none"}`;
      return { nlu: null, usage };
    }
    const form = parsed.data;
    usage.ok = true;

    // Put real values back, then trust numbers only if they appear in the customer's own text.
    const original = digitsIn(text);
    const pinRaw = unmask(form.address_pincode, map)?.replace(/\D/g, "") ?? "";
    const pincode = pinRaw && original.includes(pinRaw) ? pinRaw : null;
    const clean = (v: string | null) => {
      const s = unmask(v, map)?.trim();
      return s ? s : null;
    };
    const line1 = clean(form.address_line1);
    const landmark = clean(form.address_landmark);
    const city = clean(form.address_city);
    const hasAddress = Boolean(line1 || landmark || city || pincode);

    const weekday = form.weekday ? WEEKDAY_NAMES.indexOf(form.weekday) : null;
    const offset = form.day_offset != null && form.day_offset >= 0 && form.day_offset <= 30 ? form.day_offset : null;
    const date = form.date && /^\d{4}-\d{2}-\d{2}$/.test(form.date) ? form.date : null;
    const day = date ? { date } : offset != null ? { offset } : weekday != null ? { weekday } : null;

    return {
      nlu: {
        language: form.language,
        intent: form.intent,
        day,
        slot: form.slot,
        address: hasAddress ? { line1, landmark, city, pincode } : null,
        questionTopic: form.question_topic,
        source: "llm",
      },
      usage,
    };
  } catch (error) {
    usage.latencyMs = Date.now() - started;
    // None of these is fatal: the caller uses the rule-based parser.
    if (error instanceof Error && error.name === "TimeoutError") usage.error = "timeout";
    else if (error instanceof SyntaxError) usage.error = "bad_json";
    else if (error instanceof TypeError) usage.error = "connection"; // fetch failed to connect
    else usage.error = error instanceof Error ? error.name : "unknown";
    return { nlu: null, usage };
  }
}

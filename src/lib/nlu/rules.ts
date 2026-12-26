// Rule-based understanding. It has three jobs:
//  - hard rules that must never depend on a model (STOP)
//  - a fast path for one-word confirmations ("Yes, correct", "Haan sahi hai")
//  - a full fallback so the agent keeps working when the LLM is slow, down or unpaid
import { detectLanguage, normalizeDigits } from "../language";
import { protectDatesAndTimes } from "../pii";
import { slotForHour, type DayRequest } from "../time";
import type { Slot } from "../types";
import type { AddressParts, Intent, Nlu, NluContext, QuestionTopic } from "./schema";

const has = (text: string, re: RegExp) => re.test(text);

// ---------- opt-out ----------
// "STOP" on its own, or "stop" aimed at the messages. "stop wasting my time" is anger, not opt-out.
const OPT_OUT_PHRASES =
  /\b(unsubscribe|opt\s*-?\s*out|do\s*not\s*(message|msg|text|contact|disturb)|don'?t\s*(message|msg|text|contact)\s*me|no\s*more\s*(messages|msgs|texts)|stop\s*(messag|msg|sms|text|send|whatsapp|contact|bhej)|(message|msg|sms)\s*(mat|na)\s*(bhej|kar)|bhejna\s*band)|संदेश\s*(मत|न)\s*भेज|मैसेज\s*(मत|न)\s*(भेज|कर)|मैसेज\s*बंद|செய்தி\s*அனுப்ப\s*வேண்டாம்|மெசேஜ்\s*(அனுப்ப\s*)?வேண்டாம்|நிறுத்து/iu;

export function isOptOut(text: string): boolean {
  const t = text.trim();
  if (/^\W*stop\W*$/i.test(t)) return true;
  if (/(^|[^A-Za-z])STOP([^A-Za-z]|$)/.test(t)) return true; // upper-case keyword anywhere
  return OPT_OUT_PHRASES.test(t);
}

// ---------- yes / no ----------
const YES_CORE = new Set(
  "yes yeah yep yup ya ok okay okk k correct right sure confirm confirmed done fine perfect haan han ha haanji ji sahi theek thik thk bilkul zaroor hmm kardo".split(" ").concat(
    ["हाँ", "हां", "हा", "जी", "सही", "ठीक", "बिल्कुल", "ज़रूर", "जरूर", "ओके", "ஆம்", "ஆமாம்", "சரி", "ஓகே", "சரியானது", "👍", "✅"],
  ),
);
const NO_CORE = new Set(
  "no nope nah nahi nahin nhi galat wrong incorrect".split(" ").concat(["नहीं", "नही", "गलत", "ग़लत", "இல்லை", "தவறு", "வேண்டாம்"]),
);
const FILLER = new Set(
  "hai h is it its that thats this please pls plz thanks thank you ty bhai bhaiya sir madam ji go ahead karo kar do kijiye then all good".split(" ").concat(
    ["है", "हैं", "धन्यवाद", "कृपया", "நன்றி", "தான்"],
  ),
);

function tokens(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{M}]+|👍|✅/gu) ?? [];
}

/** "yes" / "no" only when the whole message is nothing but agreement or disagreement words. */
export function yesNo(text: string): "yes" | "no" | null {
  const toks = tokens(text);
  if (toks.length === 0 || toks.length > 6) return null;
  const yes = toks.filter((t) => YES_CORE.has(t)).length;
  const no = toks.filter((t) => NO_CORE.has(t)).length;
  const other = toks.filter((t) => !YES_CORE.has(t) && !NO_CORE.has(t) && !FILLER.has(t)).length;
  if (other > 0) return null;
  // "nahi, sahi hai" is unusual; when both appear, the first word decides.
  if (yes > 0 && no > 0) return NO_CORE.has(toks[0]) ? "no" : "yes";
  if (yes > 0) return "yes";
  if (no > 0) return "no";
  return null;
}

/** Words that mean "no", "not" or "wait" in any of the four languages. */
const NEGATION = /\b(no|nope|not|never|cannot|cant|wont|dont|wait|hold\s+on|nahi|nahin|nhi|mat|ruko|ruk)\b|\b\w+n['’]t\b|नहीं|नही|मत|रुको|रुकिए|வேண்டாம்|வேணாம்|இல்லை|காத்திரு/i;

/** Does the message contain a "no", a "not" or a "wait"? Such a message is never a plain yes. */
export function hasNegation(text: string): boolean {
  return NEGATION.test(text);
}

// ---------- day and slot ----------
const DAY_WORDS: [RegExp, number][] = [
  [/day\s*after\s*tomorrow|\bparso[nm]?\b|\bparsu\b|परसों|நாளை\s*மறுநாள்|நாளன்னைக்கு|naalai\s*marunaal/iu, 2],
  [/\bnarso[n]?\b|नरसों|\b(in|after)\s*(3|three)\s*days\b/iu, 3],
  // "Next week" is outside the 3-day window; mapping it to +7 lets the engine explain that.
  [/\bnext\s*week\b|\bagle\s*(hafte|week)\b|अगले\s*(हफ़्ते|हफ्ते|सप्ताह)|அடுத்த\s*வாரம்/iu, 7],
  [/\btomorrow\b|\btmrw\b|\btmr\b|\btomm?orow\b|\bkal\b|कल|நாளை|நாளைக்கு|\bnaalai\b/iu, 1],
  [/\btoday\b|\baaj\b|आज|இன்று|இன்னைக்கு/iu, 0],
];
const WEEKDAYS: RegExp[] = [
  /\bsun(day)?\b|\bravivar\b|\bitwar\b|रविवार|इतवार|ஞாயிறு/iu,
  /\bmon(day)?\b|\bsomvar\b|सोमवार|திங்கள்/iu,
  /\btue(s|sday)?\b|\bmangalvar\b|मंगलवार|செவ்வாய்/iu,
  /\bwed(nesday)?\b|\bbudhvar\b|बुधवार|புதன்/iu,
  /\bthu(r|rs|rsday)?\b|\bguruvar\b|गुरुवार|வியாழன்/iu,
  /\bfri(day)?\b|\bshukravar\b|शुक्रवार|வெள்ளி/iu,
  /\bsat(urday)?\b|\bshanivar\b|शनिवार|சனி/iu,
];
const SLOT_WORDS: [RegExp, Slot][] = [
  [/\bmorning\b|\bsubah\b|\bsavere\b|\bsubha\b|सुबह|सवेरे|காலை|\bkaalai\b/iu, "morning"],
  [/\bafternoon\b|\bnoon\b|\bdopahar\b|\bdopeher\b|\bdopehar\b|\bdupahar\b|दोपहर|மதியம்|பிற்பகல்/iu, "afternoon"],
  [/\bevening\b|\bshaam\b|\bsham\b|\bnight\b|\braat\b|शाम|रात|மாலை|சாயங்காலம்|இரவு/iu, "evening"],
];

export function parseDay(text: string, today: string): { day: DayRequest | null; slot: Slot | null } {
  const t = protectDatesAndTimes(normalizeDigits(text), today);
  let day: DayRequest | null = null;
  const date = t.match(/\[DATE:(\d{4}-\d{2}-\d{2})\]/);
  if (date) day = { date: date[1] };
  if (!day) {
    for (const [re, offset] of DAY_WORDS) {
      if (re.test(t)) { day = { offset }; break; }
    }
  }
  if (!day) {
    const wd = WEEKDAYS.findIndex((re) => re.test(t));
    if (wd >= 0) day = { weekday: wd };
  }
  let slot: Slot | null = null;
  for (const [re, s] of SLOT_WORDS) {
    if (re.test(t)) { slot = s; break; }
  }
  if (!slot) {
    const time = t.match(/\[TIME:(\d{2}):/);
    if (time) slot = slotForHour(Number(time[1]));
  }
  return { day, slot };
}

// ---------- address ----------
const ADDRESS_SIGNAL =
  /\b(flat|house|h\.?\s?no|plot|door|floor|block|tower|lane|gali|sector|road|rd|street|st|nagar|colony|apartments?|society|residency|enclave|vihar|near|landmark|opp(osite)?|behind|beside|pin\s?code|pin|address|ghar\s*ka\s*number)\b|पता|पिन\s?कोड|के\s*पास|मकान|गली|मोहल्ला|முகவரி|பின்\s?கோடு|அருகில்|வீடு|தெரு/iu;
// Words that make a piece of text look like a street address. "landmark", "near" and
// "pincode" are not enough on their own: "koi landmark nahi hai" is not an address.
const STREET_WORD =
  /\b(flat|house|h\.?\s?no|plot|door|floor|block|tower|lane|gali|sector|road|rd|street|nagar|colony|apartments?|society|residency|enclave|vihar|marg|chowk|bazaar|market|phase|cross|main)\b|मकान|गली|मोहल्ला|नगर|कॉलोनी|வீடு|தெரு|நகர்/iu;
const NO_LANDMARK =
  /\b(no|koi|kuch)\s+(landmark|nishaan)\b|\blandmark\s+(nahi+n?|nhi|none|no)\b|\b(nahi+n?|nhi)\s+hai\b.*landmark|landmark.*\b(nahi+n?|nhi)\s+hai\b|लैंडमार्क\s*नहीं|कोई\s*लैंडमार्क\s*नहीं|அடையாளம்\s*(எதுவும்\s*)?இல்லை|landmark\s*இல்லை/iu;
const PIN_WORD = /pin\s?code|zip\s?code|\bpin\b|पिन\s?कोड|पिन|பின்\s?கோடு|பின்/giu;
const LANDMARK_BEFORE = /^(?:near(?:\s+to|by)?|landmark\s*(?:is|:|-)?|opp(?:osite)?\.?(?:\s+to)?|behind|beside|next\s+to|in\s+front\s+of)\s+(.+)$/iu;
const LANDMARK_AFTER = /^(.+?)\s+(?:ke\s+(?:paas|pass|pas|samne|saamne|peeche|bagal)|के\s+(?:पास|सामने|पीछे|बगल)|அருகில்|அருகே|பக்கத்தில்|எதிரில்|பின்னால்)\s*(?:hai|है)?$/iu;
const LEAD_IN = /^(?:it\s+is|it's|its|this\s+is|full\s+address(?:\s+is)?|(?:my\s+)?(?:new\s+|correct\s+|right\s+)?address(?:\s+is)?|deliver\s+(?:it\s+)?(?:to|at)|sahi\s+address|naya\s+address|सही\s+पता|नया\s+पता|சரியான\s+முகவரி)\s*[:\-]?\s*/iu;
const PIN_ONLY_FILLER = /sorry|it\s+is|it's|actually|correct|sahi|hai|है|माफ़?\s*कीजिए|क्षमा|मन्निक्कवुम्|மன்னிக்கவும்|is|the|my|mera|मेरा|என்|galti|mistake|typo/giu;

function findPincode(text: string): string | null {
  // A number right after the word "pin/pincode" wins, whatever its length, so that a
  // mistyped 5-digit pincode is still caught and rejected instead of being ignored.
  const afterWord = text.match(/(?:pin\s?code|zip\s?code|\bpin\b|पिन\s?कोड|பின்\s?கோடு)\s*(?:is|hai|है|:|-|no\.?|number)?\s*(\d{3,8})/iu);
  if (afterWord) return afterWord[1];
  const runs = [...text.matchAll(/(?<![\d-])\d{5,7}(?![\d-])/g)].map((m) => m[0]);
  if (runs.length === 0) return null;
  return runs.find((r) => r.length === 6) ?? runs[runs.length - 1];
}

export function parseAddress(raw: string): AddressParts | null {
  const text = normalizeDigits(raw).trim();
  if (NO_LANDMARK.test(text) && !/\d{5,7}/.test(text)) return null; // "there is no landmark" is an answer, not an address
  const pincode = findPincode(text);
  if (!pincode && !ADDRESS_SIGNAL.test(text)) return null;

  // Drop lead-in sentences ("The address is wrong. It is ...") and keep the address body.
  const sentences = text.split(/(?<=[.।!?:])\s+/u);
  const start = sentences.findIndex((s) => /\d/.test(s) || s.includes(","));
  let body = (start >= 0 ? sentences.slice(start) : sentences).join(" ").replace(LEAD_IN, "");
  if (pincode) body = body.replace(new RegExp(`(?<!\\d)${pincode}(?!\\d)`), " ");
  body = body.replace(PIN_WORD, " ");

  const line1: string[] = [];
  let landmark: string | null = null;
  for (const seg of body.split(/[,;\n]+/)) {
    const s = seg.replace(/[.।]+$/u, "").replace(/\s+/g, " ").trim().replace(LEAD_IN, "");
    if (!s) continue;
    const before = s.match(LANDMARK_BEFORE);
    const after = s.match(LANDMARK_AFTER);
    if (before || after) {
      landmark = (before ? before[1] : after![1]).trim();
    } else {
      line1.push(s);
    }
  }

  // Keep line1 only if it looks like an address: it must contain a number or an address word.
  // This stops "Sorry, it is 400021" from producing line1 = "Sorry, it is".
  let line = line1.join(", ");
  const leftover = line.replace(PIN_ONLY_FILLER, "").replace(/[\s,.-]/g, "");
  if (!(/\d/.test(line) || STREET_WORD.test(line)) || leftover.length < 3) line = "";

  if (!line && !landmark && !pincode) return null;
  return { line1: line || null, landmark, city: null, pincode };
}

// ---------- other intents ----------
const ABUSE =
  /\b(idiots?|useless|stupid|fools?|morons?|bastards?|fraud|frauds|scam(mers?)?|cheat(ers)?|hell|damn|shut\s*up|f+u+c+k\w*|sh[i1]t|bloody|nonsense|rubbish|pathetic|worst|pagal|bekaar|bekar|bakwas|chor|chutiya\w*|kutt[ae]|kamine|harami|saale|bewakoof|gadhe|ullu|dimaag\s*mat\s*kha\w*|bhaad\s*mein)\b|बेकार|पागल|बकवास|चोर|बेवकूफ|कमीने|हरामी|गधे|परेशान\s*मत|दिमाग\s*मत|பயனற்ற|முட்டாள்|தொல்லை|மோசடி|கேவலம்|நாய்/iu;
const PROMISE =
  /\b(discounts?|refunds?|cash\s*back|coupon|voucher|compensation|free\s*(delivery|shipping)|\d+\s*%\s*off|%\s*off|price\s*(kam|reduce|less)|paise?\s*(kam|wapas)|chh?oot|rebate|offer\s*do)\b|छूट|रिफंड|डिस्काउंट|पैसे\s*वापस|कैशबैक|मुफ़?्त|தள்ளுபடி|ரீஃபண்ட்|பணம்\s*திரும்ப|இலவச/iu;
const REFUSE =
  /\b(never|not|did\s*n[o']?t|didnt|have\s*not|haven'?t)\s*(ordered?|placed?)\b|\bnot\s*my\s*order\b|\b(do\s*not|don'?t|dont|no\s*longer)\s*(want|need)\b|\bcancel\b|\breturn\s*(it|this|the|order)\b|\bsend\s*(it\s*)?back\b|\brto\b|\bnahi+n?\s*chahiye\b|\bnhi\s*chahiye\b|\border\s*(hi\s*)?(nahi+n?|nhi)\s*ki(ya|a)\b|\bwapas\s*(le|bhej|kar)\b|\bcancel\s*kar\w*\b|\bmana\s*kar\b|नहीं\s*चाहिए|ऑर्डर\s*नहीं\s*किया|रद्द|वापस\s*(ले|भेज|कर)|कैंसिल|வேண்டாம்|ஆர்டர்\s*செய்யவில்லை|ரத்து|திருப்பி\s*அனுப்ப/iu;
const PREPAID =
  /\b(online|upi|g\s*pay|gpay|google\s*pay|phone\s*pe|phonepe|paytm|net\s*banking|debit\s*card|credit\s*card|card\s*se|pre\s*-?\s*paid|payment\s*link|pay\s*link|link\s*(bhej|send)|pay\s*now|pay\s*(it\s*)?online)\b|ऑनलाइन|यूपीआई|भुगतान\s*लिंक|लिंक\s*भेज|ஆன்லைன|யூபிஐ|லிங்க்/iu;
const WANT =
  /\b(i\s*want\s*it|want\s*(it|the\s*order|my\s*order)|deliver|redeliver|re-?attempt|send\s*it|bring\s*it|come\b|haan\s*chahiye|chahiye|bhej\s*do|aa\s*jao|le\s*aao|de\s*do)\b|चाहिए|भेज\s*दीजिए|भेज\s*दो|आ\s*जाइए|வேண்டும்|அனுப்புங்கள்|வாருங்கள்|கொண்டு\s*வாருங்கள்/iu;
const HUMAN =
  /\b(call\s*me|talk\s*to\s*(a\s*)?(human|person|agent|someone|executive)|customer\s*care|speak\s*to|real\s*person|phone\s*kar\w*|call\s*kar\w*|baat\s*kar\w*)\b|कॉल\s*कर|बात\s*कर|फ़?ोन\s*कर|அழைக்கவும்|பேச\s*வேண்டும்|கால்\s*பண்ணுங்க/iu;
const OFF_TOPIC =
  /\b(cricket|match|score|ipl|movie|film|song|weather|mausam|joke|news|recommend|suggest)\b|\bacch?a\s+\w+\s+bata\w*|मैच|क्रिकेट|मौसम|மேட்ச்|கிரிக்கெட்|வானிலை/iu;
const QUESTION_MARK = /\?|\b(what|when|where|which|who|why|how|kya|kab|kahan|kaha|kaun|kon|kitn[aei]|kyun|kyu|kaise)\b|क्या|कब|कहाँ|कौन|कितन|क्यों|कैसे|என்ன|எப்போது|எங்கே|யார்|எவ்வளவு|ஏன்|எப்படி/iu;
const ABOUT_DELIVERY =
  /\b(order|parcel|package|delivery|deliver|courier|shipment|item|product|amount|cod|cash|pay|payment|price|paise|paisa|rupees?|rs|aayega|aaega|pahunch\w*|address|slot|time|awb|tracking)\b|ऑर्डर|पार्सल|डिलीवरी|कूरियर|पैसे|रुपय|पता|ஆர்டர்|பார்சல்|டெலிவரி|பணம்|ரூபாய்|முகவரி/iu;

function questionTopic(text: string): QuestionTopic {
  if (has(text, /\b(how\s*much|amount|price|cod|kitn[aei]\s*(paise?|rupa|ka|dena)|pay|paise|rupees?)\b|कितन|पैसे|रुपय|எவ்வளவு|பணம்/iu)) return "amount";
  if (has(text, /\b(who|kaun|kon)\b|कौन|யார்/iu)) return "identity";
  if (has(text, /\b(which|what|kya|kaun\s*sa|konsa)\s*(order|parcel|item|product)|\bwhat\s*is\s*(this|it)\b|\bkya\s*hai\b|कौन\s*सा|क्या\s*है|என்ன\s*(ஆர்டர்|பார்சல்)/iu)) return "order";
  if (has(text, /\b(when|kab|what\s*time|kitne\s*baje)\b|कब|எப்போது/iu)) return "timing";
  return "other";
}

export function rulesNlu(text: string, ctx: NluContext): Nlu {
  const t = normalizeDigits(text).trim();
  const base: Omit<Nlu, "intent"> = { language: detectLanguage(t), day: null, slot: null, address: null, questionTopic: null, source: "rules" };
  const result = (intent: Intent, extra: Partial<Nlu> = {}): Nlu => ({ ...base, intent, ...extra });

  if (isOptOut(t)) return result("opt_out");

  const yn = yesNo(t);
  if (yn) return result(yn, { source: "fast" });
  // "No landmark" answers the landmark question. Anywhere else it changes nothing.
  if (NO_LANDMARK.test(t) && !/\d{5,7}/.test(t)) return result(ctx.awaiting === "landmark" ? "no" : "unclear");
  if (has(t, /\bwho\s+(is|are)\s+(this|you|u)\b|\b(kaun|kon)\s+(ho|hai|bol)\w*|\baap\s+(kaun|kon)\b|आप\s*कौन|कौन\s*(बोल|हो|है)|நீங்கள்\s*யார்|யார்\s*(இது|நீங்கள்)/iu)) return result("question", { questionTopic: "identity" });

  const isQuestion = has(t, QUESTION_MARK);
  const address = parseAddress(t);
  // An address is written in Roman letters whatever language the customer speaks, so the
  // language is judged on the words around it. Only an address -> keep the current language.
  if (address) {
    let around = t;
    for (const part of [address.line1, address.landmark, address.pincode]) if (part) around = around.replace(part, " ");
    base.language = detectLanguage(around.replace(/\b(near|landmark|pincode|pin|address)\b/gi, " "));
  }
  const { day, slot } = parseDay(t, ctx.today);
  // "What is the cricket score today?" mentions a day but is not about the delivery.
  const offTopicQuestion = (isQuestion || has(t, OFF_TOPIC)) && !slot && !address && !has(t, ABOUT_DELIVERY) && !has(t, WANT) && !has(t, PREPAID);

  if (has(t, PROMISE)) return result("promise_request");
  if (has(t, ABUSE) && !address && !slot && !(day && has(t, WANT))) return result("abuse");
  if (offTopicQuestion) return result("off_topic");
  if (has(t, HUMAN)) return result("human");
  if (has(t, REFUSE)) return result("refuse");

  // A bare number while we are waiting for a pincode is a pincode, whatever its length.
  if (!address && ctx.awaiting === "pincode") {
    const digits = t.match(/\d{3,8}/);
    if (digits) return result("address", { address: { line1: null, landmark: null, city: null, pincode: digits[0] } });
  }
  // A short free-text answer while we are waiting for a landmark is the landmark.
  if (!address && !day && !slot && ctx.awaiting === "landmark" && t.length <= 60 && !isQuestion) {
    return result("address", { address: { line1: null, landmark: t.replace(/[.।]+$/u, ""), city: null, pincode: null } });
  }

  const wantsPrepaid = has(t, PREPAID);
  if (address && (address.line1 || address.pincode || ctx.awaiting === "address" || ctx.awaiting === "landmark")) {
    return result(wantsPrepaid ? "prepaid" : "address", { address, day, slot });
  }
  if (wantsPrepaid) return result("prepaid", { day, slot });
  if (day || slot) return result("reschedule", { day, slot });
  if (isQuestion && has(t, ABOUT_DELIVERY)) return result("question", { questionTopic: questionTopic(t) });
  if (has(t, WANT)) return result("want_delivery");
  if (isQuestion) return result("off_topic");
  return result("unclear");
}

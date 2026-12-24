// PII handling. Two jobs:
//  1. maskForLlm: before any text goes to the LLM, replace the customer's name, phone
//     numbers, emails and every other number (house number, pincode) with placeholder
//     tokens. The model fills its form using the tokens and we swap the real values
//     back in locally. Dates and clock times are converted to safe tokens first, so
//     the model can still understand "on the 26th at 5 pm".
//  2. redact: scrub anything that reaches application logs.
import { normalizeDigits } from "./language";

export interface MaskResult {
  masked: string;
  /** token -> original value */
  map: Record<string, string>;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
  "जनवरी": 1, "फरवरी": 2, "मार्च": 3, "अप्रैल": 4, "मई": 5, "जून": 6, "जुलाई": 7, "अगस्त": 8,
  "सितंबर": 9, "अक्टूबर": 10, "नवंबर": 11, "दिसंबर": 12,
  "ஜனவரி": 1, "பிப்ரவரி": 2, "மார்ச்": 3, "ஏப்ரல்": 4, "மே": 5, "ஜூன்": 6, "ஜூலை": 7,
  "ஆகஸ்ட்": 8, "செப்டம்பர்": 9, "அக்டோபர்": 10, "நவம்பர்": 11, "டிசம்பர்": 12,
};
const MONTH_ALT = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join("|");

// "26 Dec", "26th December", "26 दिसंबर"
const DAY_MONTH = new RegExp(`(?<![\\d-])(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?(${MONTH_ALT})(?![a-z])`, "giu");
// "Dec 26"
const MONTH_DAY = new RegExp(`(?<![a-z])(${MONTH_ALT})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)`, "giu");
// "26th", "26 tarikh", "26 तारीख", "26 ஆம் தேதி". A bare ordinal only counts as a date when
// nothing address-like follows it, so "2nd Cross" and "3rd Floor" are left alone.
const DAY_ONLY =
  /(?<![\d-])(\d{1,2})(?:(?:st|nd|rd|th)(?=\s*(?:$|[.,!?]|ko\b|at\b|in\b|tak\b|morning|afternoon|evening|subah|shaam|sham|dopahar))|\s*(?:tarikh|tareekh|तारीख|ஆம் தேதி|தேதி))/giu;
// "5 pm", "5:30pm", "5 baje", "5 बजे", "5 மணி"
const CLOCK = /(?<![\d-])(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|baje|बजे|மணி)(?![a-z])/giu;

function dateToken(day: number, month: number | null, today: string): string | null {
  if (day < 1 || day > 31) return null;
  let [y, m] = today.split("-").map(Number);
  const todayDay = Number(today.slice(8, 10));
  if (month) {
    if (month < m) y += 1; // "5 Jan" said in December means next year
    m = month;
  } else if (day < todayDay) {
    m += 1; // "the 2nd" said on the 28th means next month
    if (m > 12) { m = 1; y += 1; }
  }
  return `[DATE:${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}]`;
}

/**
 * Turn dates and clock times into tokens that carry meaning but no PII.
 * `seen` records token -> original text so a token can be turned back if needed.
 */
export function protectDatesAndTimes(text: string, today: string, seen: Record<string, string> = {}): string {
  const keep = (token: string | null, original: string) => {
    if (!token) return original;
    seen[token] = original;
    return token;
  };
  let out = text;
  out = out.replace(DAY_MONTH, (all, d: string, mon: string) => keep(dateToken(Number(d), MONTHS[mon.toLowerCase()], today), all));
  out = out.replace(MONTH_DAY, (all, mon: string, d: string) => keep(dateToken(Number(d), MONTHS[mon.toLowerCase()], today), all));
  out = out.replace(DAY_ONLY, (all, d: string) => keep(dateToken(Number(d), null, today), all));
  out = out.replace(CLOCK, (all, h: string, min: string | undefined, unit: string) => {
    let hour = Number(h);
    if (hour > 23) return all;
    const u = unit.toLowerCase().replace(/\./g, "");
    if (u === "pm" && hour < 12) hour += 12;
    if (u === "am" && hour === 12) hour = 0;
    // "5 baje" with no am/pm: deliveries happen in the day, so 1..7 means afternoon/evening.
    if (u !== "am" && u !== "pm" && hour >= 1 && hour <= 7) hour += 12;
    return keep(`[TIME:${String(hour).padStart(2, "0")}:${min ?? "00"}]`, all);
  });
  return out;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function maskForLlm(text: string, known: { name?: string; today: string }): MaskResult {
  const map: Record<string, string> = {};
  let n = 0;
  const token = (kind: string, value: string) => {
    const t = `[${kind}_${++n}]`;
    map[t] = value;
    return t;
  };

  let out = protectDatesAndTimes(normalizeDigits(text), known.today, map);

  // Hide our own tokens from the digit pass below, then put them back.
  const kept: string[] = [];
  out = out.replace(/\[(?:DATE|TIME):[^\]]+\]/g, (t) => `\u0000${kept.push(t) - 1}\u0000`);

  out = out.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, (m) => token("EMAIL", m));
  for (const part of (known.name ?? "").split(/\s+/).filter((p) => p.length >= 3)) {
    out = out.replace(new RegExp(`(?<![\\p{L}])${escapeRegExp(part)}(?![\\p{L}])`, "giu"), () => "[NAME]");
  }
  // Phone numbers: 10 digits, optional +91/0 prefix, optional spaces or dashes inside.
  out = out.replace(/(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g, (m) => token("PHONE", m));
  // Every other number. The token keeps the digit count (D6 = six digits) so the model
  // can tell a pincode-shaped number from a house number without seeing either.
  out = out.replace(/\d+/g, (m) => token(`D${m.length}`, m));

  out = out.replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)]);
  return { masked: out, map };
}

/** Put the real values back into a string the model returned. */
export function unmask(value: string | null | undefined, map: Record<string, string>): string | null {
  if (value == null) return null;
  return value.replace(/\[(?:(?:EMAIL|PHONE|D\d+)_\d+|(?:DATE|TIME):[^\]]+)\]/g, (t) => map[t] ?? t);
}

/** For logs: hide long digit runs and emails. Message bodies should not be logged at all. */
export function redact(text: string): string {
  return normalizeDigits(text)
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/\d{4,}/g, (m) => `[${m.length} digits]`);
}

/** 9167021521 -> 91••••••21 for the ops console. */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 6) return "•".repeat(digits.length);
  return `${digits.slice(0, 2)}${"•".repeat(digits.length - 4)}${digits.slice(-2)}`;
}

export function firstName(name: string | null | undefined): string {
  return (name ?? "").trim().split(/\s+/)[0] ?? "";
}

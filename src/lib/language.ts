// Language detection without an LLM. Script decides Hindi and Tamil; for Roman script
// we look for common Hinglish words. Short or numeric messages return null so the
// conversation keeps the language it already had.
import type { Lang } from "./types";

const DEVANAGARI = /[\u0900-\u097F]/g;
const TAMIL = /[\u0B80-\u0BFF]/g;
const LATIN = /[A-Za-z]/g;

// Words that are clearly Hindi when written in Roman script. Words that are also
// English ("do", "to", "the", "me", "par") are left out on purpose.
const HINGLISH_WORDS = new Set(
  (
    "hai hain haan han nahi nahin nhi kal parso parson aaj subah shaam sham dopahar dopeher " +
    "karo kar karna kardo kijiye bhej bhejo bhejna chahiye mujhe mera meri mere ghar theek thik " +
    "galat paas wapas bhaiya bhai kyun kyu kya tha thi hoon hun abhi paise paisa mat band raha rahi " +
    "liya diya jao aao lunga lungi dunga toh aap tum hum ho ka ki ke ko se mein pe sahi accha acha " +
    "batao bata kaun kab kitna kitne wala wali baad pehle phir bekaar pagal dimaag baar baje raat " +
    "ji bilkul zaroor order hi sakta sakti karta karti jeeta naya purana"
  ).split(/\s+/),
);

function count(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length;
}

export function detectLanguage(text: string): Lang | null {
  const deva = count(text, DEVANAGARI);
  const tamil = count(text, TAMIL);
  if (tamil > 0 && tamil >= deva) return "ta";
  if (deva > 0) return "hi";

  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (count(text, LATIN) < 2 || words.length === 0) return null;

  const hits = words.filter((w) => HINGLISH_WORDS.has(w)).length;
  // One Hinglish word in a short message, or a clear share of a longer one.
  if (hits >= 1 && (words.length <= 6 || hits / words.length >= 0.2)) return "hinglish";
  // A lone English word ("ok", "STOP", "yes") says nothing about language.
  if (words.length < 2) return null;
  return "en";
}

/** Does a Roman-letter message contain at least one clearly Hindi word ("kal", "bhej", "hai")? */
export function hasHinglishWords(text: string): boolean {
  return (text.toLowerCase().match(/[a-z]+/g) ?? []).some((w) => HINGLISH_WORDS.has(w));
}

/** Convert Devanagari and Tamil digits to ASCII so pincodes written in either script work. */
export function normalizeDigits(text: string): string {
  return text.replace(/[\u0966-\u096F\u0BE6-\u0BEF]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const zero = code >= 0x0be6 ? 0x0be6 : 0x0966;
    return String(code - zero);
  });
}

/** Language for the first message, before the customer has written anything. */
export function openingLanguage(preferred: string | null | undefined, allowed: Lang[]): Lang {
  const map: Record<string, Lang> = { en: "en", hi: "hi", ta: "ta", hinglish: "hinglish" };
  const lang = (preferred && map[preferred]) || "en";
  return allowed.includes(lang) ? lang : "en";
}

// Promise guard. The agent only speaks through templates, so it cannot promise
// anything. People on the ops desk type freely, so their messages are checked here
// before they are sent: brands do not allow refunds, discounts or free delivery to be
// promised on this channel (client brief).
const PROMISE_WORDS =
  /\b(refunds?|discounts?|cash\s*back|coupon|voucher|compensat\w+|free\s*(delivery|shipping)|\d+\s*%\s*off|%\s*off|money\s*back|chh?oot|paise\s*wapas)\b|छूट|रिफंड|डिस्काउंट|कैशबैक|मुफ़?्त|पैसे\s*वापस|தள்ளுபடி|ரீஃபண்ட்|இலவச/iu;
// "I cannot offer a discount" is fine; "you will get a discount" is not.
const NEGATION = /\b(can(?:not|'t| not)|unable|not able|no|don'?t|do not|won'?t|will not|never|nahi+n?|nhi)\b|नहीं|முடியாது|இல்லை/iu;

export function promiseProblem(text: string): string | null {
  const hit = text.match(PROMISE_WORDS);
  if (!hit) return null;
  const sentence = text.split(/[.!?।\n]/).find((s) => PROMISE_WORDS.test(s)) ?? text;
  if (NEGATION.test(sentence)) return null;
  return `This message mentions "${hit[0]}". Refunds, discounts and free delivery cannot be promised on this channel.`;
}

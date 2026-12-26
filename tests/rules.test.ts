import { describe, expect, it } from "vitest";
import { hasNegation, isOptOut, parseAddress, parseDay, rulesNlu, yesNo } from "@/lib/nlu/rules";
import { reconcile } from "@/lib/nlu";
import type { Nlu, NluContext } from "@/lib/nlu/schema";

const ctx: NluContext = { reasonCode: "CUSTOMER_NOT_REACHABLE", awaiting: "day_and_slot", today: "2026-12-24" };

describe("opt-out", () => {
  it("catches STOP and its variants", () => {
    for (const t of ["STOP", "stop", " Stop. ", "stop bhejna band karo", "please unsubscribe", "message mat bhejo", "Please STOP now"]) {
      expect(isOptOut(t), t).toBe(true);
    }
  });
  it("does not treat anger as opt-out", () => {
    expect(isOptOut("You people are useless idiots, stop wasting my time")).toBe(false);
    expect(rulesNlu("You people are useless idiots, stop wasting my time", ctx).intent).toBe("abuse");
  });
});

describe("yes / no", () => {
  it("accepts confirmations in all four languages", () => {
    for (const t of ["Yes, correct", "Haan sahi hai", "हाँ, सही है", "ஆம், சரி", "ok", "👍"]) expect(yesNo(t), t).toBe("yes");
  });
  it("accepts refusals", () => {
    for (const t of ["no", "Nahi", "नहीं", "இல்லை"]) expect(yesNo(t), t).toBe("no");
  });
  it("is not fooled by longer sentences", () => {
    expect(yesNo("Yes I want it, tomorrow evening works")).toBeNull();
    expect(yesNo("Address galat hai")).toBeNull();
  });
});

describe("day and slot", () => {
  it("understands relative days in four languages", () => {
    expect(parseDay("parso subah theek hai", ctx.today)).toEqual({ day: { offset: 2 }, slot: "morning" });
    expect(parseDay("कल शाम को भेज दीजिए", ctx.today)).toEqual({ day: { offset: 1 }, slot: "evening" });
    expect(parseDay("நாளை மறுநாள் மதியம் அனுப்புங்கள்", ctx.today)).toEqual({ day: { offset: 2 }, slot: "afternoon" });
    expect(parseDay("day after tomorrow in the evening", ctx.today)).toEqual({ day: { offset: 2 }, slot: "evening" });
  });
  it("understands dates, weekdays and clock times", () => {
    expect(parseDay("deliver on 26 Dec at 5 pm", ctx.today)).toEqual({ day: { date: "2026-12-26" }, slot: "evening" });
    expect(parseDay("Saturday morning please", ctx.today)).toEqual({ day: { weekday: 6 }, slot: "morning" });
  });
});

describe("address", () => {
  it("splits line1, landmark and pincode", () => {
    expect(parseAddress("The address is wrong. It is Flat 302, Shanti Apartments, Sector 21, near SBI ATM, pincode 560038")).toEqual({
      line1: "Flat 302, Shanti Apartments, Sector 21", landmark: "SBI ATM", city: null, pincode: "560038",
    });
    expect(parseAddress("पता गलत है। Plot 9, Lane 4, Shivaji Colony, Reliance Fresh के पास, पिनकोड 110016")).toMatchObject({
      line1: "Plot 9, Lane 4, Shivaji Colony", landmark: "Reliance Fresh", pincode: "110016",
    });
    expect(parseAddress("முகவரி தவறு. B-17, Green Park Extension, Hanuman temple அருகில், பின்கோடு 600020")).toMatchObject({
      line1: "B-17, Green Park Extension", landmark: "Hanuman temple", pincode: "600020",
    });
  });
  it("keeps a mistyped pincode so it can be rejected", () => {
    expect(parseAddress("House 14, 2nd Cross, Kamaraj Nagar, landmark Reliance Fresh, pin 40002")?.pincode).toBe("40002");
  });
  it("reads a pincode-only correction", () => {
    expect(parseAddress("Sorry, it is 400021")).toEqual({ line1: null, landmark: null, city: null, pincode: "400021" });
    expect(parseAddress("माफ़ कीजिए, 800012 है")).toMatchObject({ line1: null, pincode: "800012" });
  });
});

describe("intents", () => {
  const intent = (t: string, c: NluContext = ctx) => rulesNlu(t, c).intent;
  it("classifies the common cases", () => {
    expect(intent("UPI link bhej do, abhi pay karta hoon")).toBe("prepaid");
    expect(intent("I never ordered this. Cancel it.")).toBe("refuse");
    expect(intent("Discount do toh le lunga")).toBe("promise_request");
    expect(intent("What is the cricket score today?")).toBe("off_topic");
    expect(intent("Kitne paise dene hain?")).toBe("question");
    expect(intent("call me please")).toBe("human");
    expect(intent("Haan chahiye. kal dopahar mein aa jao bhaiya")).toBe("reschedule");
  });
  it("uses what the agent was waiting for", () => {
    expect(rulesNlu("411021", { ...ctx, awaiting: "pincode" }).address?.pincode).toBe("411021");
    expect(rulesNlu("Hanuman mandir", { ...ctx, awaiting: "landmark" }).address?.landmark).toBe("Hanuman mandir");
  });
});

describe("reconciling the model's form with checkable facts", () => {
  const form = (language: "en" | "hinglish" | "hi" | "ta"): Nlu => ({ language, intent: "reschedule", day: null, slot: null, address: null, questionTopic: null, source: "llm" });

  it("answers Hindi typed in Roman letters in Hinglish, even if the model calls it Hindi", () => {
    for (const text of ["kal subah bhej do", "us din cash nahi tha. Monday shaam ko aa jao, cash de dunga", "Address galat likha hai. Flat 302, Shanti Apartments, MG Road, near SBI ATM, pincode 400021"]) {
      expect(reconcile(text, form("hi"), rulesNlu(text, ctx), "none").language).toBe("hinglish");
    }
  });

  it("keeps a Hindi conversation in Hindi when the message is only a pincode or an address", () => {
    for (const text of ["110051", "Flat 302, Shanti Apartments, MG Road"]) {
      expect(reconcile(text, form("hi"), rulesNlu(text, ctx), "none").language).toBe("hi");
    }
  });

  it("lets script decide for Devanagari and Tamil", () => {
    expect(reconcile("कल सुबह भेज दीजिए", form("hinglish"), rulesNlu("कल सुबह भेज दीजिए", ctx), "none").language).toBe("hi");
    expect(reconcile("நாளை காலை", form("en"), rulesNlu("நாளை காலை", ctx), "none").language).toBe("ta");
  });
});

describe("a model's yes is not enough to write", () => {
  const confirming: NluContext = { reasonCode: "CUSTOMER_REFUSED", awaiting: "confirmation", today: "2026-12-26" };
  const modelSaysYes = (): Nlu => ({ language: "en", intent: "yes", day: null, slot: null, address: null, questionTopic: null, source: "llm" });
  const read = (text: string, awaiting: NluContext["awaiting"] = "confirmation") => reconcile(text, modelSaysYes(), rulesNlu(text, { ...confirming, awaiting }), awaiting).intent;

  it("reads a reply with no, not or wait in it as turning the proposal down", () => {
    for (const text of ["no wait, I want it", "nahi nahi, cancel mat karo", "नहीं रुको, मुझे चाहिए", "வேண்டாம், எனக்கு வேண்டும்", "don't return it", "wait"]) {
      expect(hasNegation(text), text).toBe(true);
      expect(read(text), text).toBe("no");
    }
  });

  it("uses the rule parser's reading when the two disagree", () => {
    expect(read("I want it")).toBe("want_delivery");
  });

  it("accepts the model's yes for agreement the word lists do not know", () => {
    for (const text of ["that works", "ठीक है कर दीजिए", "சரி, செய்யுங்கள்"]) expect(read(text), text).toBe("yes");
  });

  it("leaves a yes alone when nothing is waiting to be confirmed", () => {
    // "Would you still like it delivered?" -> "yes, don't return it" means they want it.
    expect(read("yes, don't return it", "choice")).toBe("yes");
  });
});

describe("paying online together with another request", () => {
  it("keeps the pay-online request when the model only reports the day", () => {
    const text = "I'll pay online. Send the link and deliver on Tuesday afternoon";
    const c: NluContext = { reasonCode: "COD_NOT_READY", awaiting: "choice", today: "2026-12-26" };
    const model: Nlu = { language: "en", intent: "reschedule", day: { weekday: 2 }, slot: "afternoon", address: null, questionTopic: null, source: "llm" };
    const out = reconcile(text, model, rulesNlu(text, c), "choice");
    expect(out.intent).toBe("prepaid");
    expect(out.slot).toBe("afternoon");
  });

  it("does not add it when the customer says they cannot pay online", () => {
    const text = "I can't pay online, bring it Tuesday afternoon and I will pay cash";
    const c: NluContext = { reasonCode: "COD_NOT_READY", awaiting: "choice", today: "2026-12-26" };
    const model: Nlu = { language: "en", intent: "reschedule", day: { weekday: 2 }, slot: "afternoon", address: null, questionTopic: null, source: "llm" };
    expect(reconcile(text, model, rulesNlu(text, c), "choice").intent).toBe("reschedule");
  });
});

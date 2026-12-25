import { describe, expect, it } from "vitest";
import { isOptOut, parseAddress, parseDay, rulesNlu, yesNo } from "@/lib/nlu/rules";
import type { NluContext } from "@/lib/nlu/schema";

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

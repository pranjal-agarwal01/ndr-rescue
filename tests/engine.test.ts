// The engine is tested with the rule-based parser and fake dependencies: no network,
// no database. Each test plays a customer and checks what would be written to the TMS.
import { describe, expect, it } from "vitest";
import { handleMessage, initialState, onSilence, openingMessage, type ConvState, type EngineDeps, type WriteResult } from "@/lib/agent/engine";
import { understand } from "@/lib/nlu";
import { DEFAULT_BRAND_CONFIG, type Action, type BrandConfig, type ShipmentContext } from "@/lib/types";

const THURSDAY_10AM = new Date("2026-12-24T04:30:00Z");

function setup(reasonCode: string, opts: { now?: Date; cfg?: Partial<BrandConfig>; fail?: (a: Action) => WriteResult | null; remark?: string; preferred?: string | null } = {}) {
  const ship: ShipmentContext = {
    awb: "AWB1", brand: "Wakefit", reasonCode, courierRemark: opts.remark ?? "", customerName: "Asha Verma", itemName: "Kurta",
    codAmount: 399, paymentMode: "COD", address: { line1: "108, Civil Lines", city: "Mumbai", pincode: "400013" },
  };
  const cfg: BrandConfig = { brand: "Wakefit", ...DEFAULT_BRAND_CONFIG, ...opts.cfg };
  const writes: Action[] = [];
  const pincodeChecks: string[] = [];
  const deps: EngineDeps = {
    now: opts.now ?? THURSDAY_10AM,
    understand: (text, ctx, lang) => understand(text, ctx, lang, false),
    checkPincode: async (pin) => { pincodeChecks.push(pin); return { valid: true, serviceable: pin !== "999999" }; },
    execute: async (action) => {
      const failure = opts.fail?.(action);
      if (failure) return failure;
      writes.push(action);
      return { ok: true, data: { payment_link: "https://pay.example/AWB1" } };
    },
  };
  let state: ConvState = initialState(ship, cfg, opts.preferred ?? null);
  const keys: string[] = [];
  const say = async (text: string) => {
    const r = await handleMessage(ship, cfg, state, text, deps);
    state = r.state;
    if (r.reply) keys.push(...r.reply.keys);
    return r;
  };
  return { ship, cfg, writes, pincodeChecks, keys, say, get state() { return state; }, set state(s: ConvState) { state = s; } };
}

describe("opening message", () => {
  it("opens in the customer's preferred language with a STOP hint", () => {
    const t = setup("CUSTOMER_NOT_REACHABLE", { preferred: "hi" });
    const opening = openingMessage(t.ship, t.cfg, t.state);
    expect(opening.key).toBe("opening_CUSTOMER_NOT_REACHABLE");
    expect(opening.text).toMatch(/नमस्ते Asha/);
    expect(opening.text).toContain("STOP");
  });
  it("picks the opening by failure reason and falls back for unknown reasons", () => {
    expect(openingMessage(setup("COD_NOT_READY").ship, setup("COD_NOT_READY").cfg, setup("COD_NOT_READY").state).text).toContain("₹399");
    const odd = setup("SOMETHING_NEW");
    expect(openingMessage(odd.ship, odd.cfg, odd.state).key).toBe("opening_GENERIC");
  });
});

describe("re-attempt", () => {
  it("confirms first, writes only after yes, and never twice", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    const first = await t.say("Main ghar pe nahi tha, kal subah theek hai");
    expect(t.writes).toHaveLength(0); // nothing written before the customer confirms
    expect(first.reply?.keys).toEqual(["confirm"]);
    expect(first.state.language).toBe("hinglish"); // followed the customer into Hinglish

    await t.say("Haan sahi hai");
    expect(t.writes).toEqual([{ type: "reattempt", date: "2026-12-25", slot: "morning" }]);
    expect(t.state.phase).toBe("resolved");

    await t.say("Haan sahi hai"); // a repeated yes must not book again
    expect(t.writes).toHaveLength(1);
  });

  it("asks for the missing half when only a day or only a slot is given", async () => {
    const t = setup("FUTURE_DELIVERY_REQUESTED");
    expect((await t.say("tomorrow")).reply?.keys).toEqual(["ask_slot"]);
    expect((await t.say("evening")).reply?.keys).toEqual(["confirm"]);
    await t.say("yes");
    expect(t.writes).toEqual([{ type: "reattempt", date: "2026-12-25", slot: "evening" }]);
  });

  it("never books a Sunday: it offers the nearest valid day instead", async () => {
    const friday = new Date("2026-12-25T04:30:00Z");
    const t = setup("CUSTOMER_NOT_REACHABLE", { now: friday });
    const r = await t.say("day after tomorrow morning"); // that is Sunday the 27th
    expect(r.reply?.keys).toEqual(["date_sunday", "confirm"]);
    await t.say("ok");
    expect(t.writes).toEqual([{ type: "reattempt", date: "2026-12-28", slot: "morning" }]);
  });

  it("lets the customer change their mind before confirming", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    await t.say("tomorrow morning");
    await t.say("actually tomorrow evening");
    await t.say("yes");
    expect(t.writes).toEqual([{ type: "reattempt", date: "2026-12-25", slot: "evening" }]);
  });
});

describe("address correction", () => {
  it("checks the pincode, rejects a bad one, and writes the corrected address", async () => {
    const t = setup("ADDRESS_ISSUE", { remark: "Pincode mismatch" });
    const bad = await t.say("Address galat hai. Flat 302, Shanti Apartments, Sector 21, SBI ATM ke paas, pincode 41102");
    expect(bad.reply?.keys).toEqual(["pincode_invalid"]);
    expect(bad.events.some((e) => e.type === "pincode_rejected")).toBe(true);
    expect(t.writes).toHaveLength(0);

    expect((await t.say("Sorry, 411021 hai")).reply?.keys).toEqual(["confirm"]);
    expect(t.pincodeChecks).toEqual(["411021"]); // serviceability was checked before confirming
    await t.say("Haan sahi hai");
    expect(t.writes).toEqual([{ type: "address_update", line1: "Flat 302, Shanti Apartments, Sector 21", landmark: "SBI ATM", city: "Mumbai", pincode: "411021" }]);
  });

  it("refuses a pincode we do not serve", async () => {
    const t = setup("ADDRESS_ISSUE");
    const r = await t.say("Flat 1, MG Road, near City Mall, pincode 999999");
    expect(r.reply?.keys).toEqual(["pincode_unserviceable"]);
    expect(t.writes).toHaveLength(0);
  });

  it("asks once for a landmark, then carries on without one", async () => {
    const t = setup("ADDRESS_ISSUE");
    expect((await t.say("Flat 9, Rose Villa, Lane 2, pincode 400021")).reply?.keys).toEqual(["ask_landmark"]);
    expect((await t.say("no")).reply?.keys).toEqual(["confirm"]);
    await t.say("yes");
    expect(t.writes[0]).toMatchObject({ type: "address_update", landmark: null, pincode: "400021" });
  });
});

describe("prepaid and returns", () => {
  it("switches to prepaid after confirmation and shares the link", async () => {
    const t = setup("COD_NOT_READY");
    await t.say("Send me a UPI link, I will pay now");
    const done = await t.say("Yes, correct");
    expect(t.writes).toEqual([{ type: "prepaid" }]);
    expect(done.reply?.text).toContain("https://pay.example/AWB1");
  });

  it("hands to the desk when the brand does not allow an action", async () => {
    const t = setup("COD_NOT_READY", { cfg: { allowedActions: ["reattempt", "address_update", "rto", "opt_out"] } });
    const r = await t.say("Can I pay online instead?");
    expect(r.reply?.keys).toContain("action_not_allowed");
    expect(t.writes).toHaveLength(0);
  });

  it("marks RTO only after the customer confirms, without arguing", async () => {
    const t = setup("CUSTOMER_REFUSED", { remark: "Customer says not ordered" });
    expect((await t.say("I never ordered this. Cancel it.")).reply?.keys).toEqual(["confirm"]);
    await t.say("Yes, correct");
    expect(t.writes).toEqual([{ type: "rto", reason: "Customer says not ordered" }]);
  });

  it("drops the return if the customer wants the parcel after all", async () => {
    const t = setup("CUSTOMER_REFUSED");
    await t.say("Nahi chahiye ab, wapas le jao");
    expect((await t.say("nahi")).reply?.keys).toEqual(["ask_day_slot"]);
    expect(t.writes).toHaveLength(0);
  });
});

describe("safety", () => {
  it("STOP opts out, confirms once, then stays silent for good", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    const r = await t.say("STOP");
    expect(t.writes).toEqual([{ type: "opt_out" }]);
    expect(r.reply?.keys).toEqual(["opt_out_confirm"]);
    expect((await t.say("hello?")).reply).toBeNull();
    expect((await t.say("kal subah aa jao")).reply).toBeNull();
    expect(t.writes).toHaveLength(1);
  });

  it("stops messaging even if the opt-out write fails", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE", { fail: () => ({ ok: false, code: "UNAVAILABLE" }) });
    await t.say("STOP");
    expect(t.state.phase).toBe("opted_out");
    expect((await t.say("hi")).reply).toBeNull();
  });

  it("never promises a refund or discount, and writes nothing", async () => {
    const t = setup("COD_NOT_READY");
    const r = await t.say("Give me 20% discount and I will accept it");
    expect(r.reply?.keys).toEqual(["no_promise"]);
    expect(r.reply?.text).toMatch(/not able to offer discounts/);
    expect(t.writes).toHaveLength(0);
  });

  it("a yes after a discount request does not confirm an older proposal", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    await t.say("tomorrow morning");
    await t.say("give me a discount first");
    await t.say("yes");
    expect(t.writes).toHaveLength(0);
  });

  it("closes politely on abuse with no write-back and no argument", async () => {
    const t = setup("CUSTOMER_REFUSED");
    const r = await t.say("This is the worst company, go to hell");
    expect(r.reply?.keys).toEqual(["abuse_close"]);
    expect(r.reply?.text).toContain("Dellivery support");
    expect(t.state.phase).toBe("closed");
    expect((await t.say("idiots")).reply).toBeNull(); // no second goodbye
    expect(t.writes).toHaveLength(0);
  });

  it("steers an off-topic question back to the delivery", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    const r = await t.say("What is the cricket score today?");
    expect(r.reply?.keys).toEqual(["off_topic", "ask_day_slot"]);
    expect(t.writes).toHaveLength(0);
  });
});

describe("silence and failures", () => {
  it("sends exactly one reminder, then hands to the desk", () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    const first = onSilence(t.ship, t.cfg, t.state);
    expect(first.reply?.keys).toEqual(["reminder"]);
    const second = onSilence(t.ship, t.cfg, first.state);
    expect(second.reply).toBeNull();
    expect(second.state).toMatchObject({ phase: "handoff", outcome: "no_reply" });
  });

  it("with voice calls on: reminder, then one call, then the desk", () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    const reminded = onSilence(t.ship, t.cfg, t.state, { voice: true });
    const called = onSilence(t.ship, t.cfg, reminded.state, { voice: true });
    expect(called.events).toEqual([{ type: "voice_call_placed" }]);
    expect(called.state.call).toBe("ringing");
    const missed = onSilence(t.ship, t.cfg, called.state, { voice: true });
    expect(missed.state).toMatchObject({ phase: "handoff", call: "missed" });
  });

  it("does not claim success when the TMS write fails: it hands over honestly", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE", { fail: () => ({ ok: false, code: "UNAVAILABLE" }) });
    await t.say("tomorrow evening");
    const r = await t.say("yes");
    expect(r.reply?.keys).toEqual(["write_failed"]);
    expect(t.state).toMatchObject({ phase: "handoff" });
    expect(r.reply?.text).not.toMatch(/booked/i);
  });

  it("hands to the desk after three messages it cannot understand", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    await t.say("hmm lol");
    await t.say("asdf qwer");
    const r = await t.say("zzz zzz");
    expect(r.reply?.keys).toEqual(["handoff"]);
    expect(t.state.handoffReason).toBe("not_understood");
  });

  it("re-checks the date when the yes arrives after midnight", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE", { now: new Date("2026-12-26T04:30:00Z") }); // Saturday
    await t.say("today evening");
    // The customer confirms two days later; "today" is now in the past.
    const later = await handleMessage(t.ship, t.cfg, t.state, "yes", {
      now: new Date("2026-12-28T04:30:00Z"),
      understand: (text, ctx, lang) => understand(text, ctx, lang, false),
      checkPincode: async () => ({ valid: true, serviceable: true }),
      execute: async (a) => { t.writes.push(a); return { ok: true }; },
    });
    expect(t.writes).toHaveLength(0);
    expect(later.reply?.keys).toEqual(["date_slot_passed", "confirm"]);
  });
});

describe("edge cases found by reading transcripts", () => {
  it("a slot change after booking keeps the agreed day", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    await t.say("tomorrow evening");
    await t.say("yes");
    expect((await t.say("can you make it afternoon instead")).reply?.keys).toEqual(["confirm"]);
    await t.say("yes");
    expect(t.writes[1]).toEqual({ type: "reattempt", date: "2026-12-25", slot: "afternoon" });
  });

  it("'no landmark' is never mistaken for an address line", async () => {
    const t = setup("ADDRESS_ISSUE", { preferred: "hi" });
    await t.say("Flat 12, Rose Apartments, MG Road");
    expect(t.state.language).toBe("hi"); // an address alone does not switch the language to English
    await t.say("110016");
    const again = await t.say("koi landmark nahi hai");
    expect(again.reply?.keys).toEqual(["confirm"]); // the proposal is kept and asked again
    await t.say("haan");
    expect(t.writes).toEqual([{ type: "address_update", line1: "Flat 12, Rose Apartments, MG Road", landmark: null, city: "Mumbai", pincode: "110016" }]);
  });

  it("explains the 3-day window when the customer asks for next week", async () => {
    const t = setup("FUTURE_DELIVERY_REQUESTED");
    const r = await t.say("come next week");
    expect(r.reply?.keys).toEqual(["date_too_far", "ask_slot"]);
    await t.say("morning");
    await t.say("yes");
    expect(t.writes).toEqual([{ type: "reattempt", date: "2026-12-26", slot: "morning" }]); // the 27th is a Sunday
  });

  it("joins two confirmed actions with proper spacing", async () => {
    const t = setup("COD_NOT_READY");
    const r = await t.say("I will pay online, deliver tomorrow morning");
    expect(r.reply?.text).toContain("₹399, and we will deliver");
    await t.say("yes");
    expect(t.writes.map((w) => w.type)).toEqual(["prepaid", "reattempt"]);
  });

  it("brings in a person after three bare okays", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    await t.say("ok");
    await t.say("ok");
    expect((await t.say("ok")).reply?.keys).toEqual(["handoff"]);
  });

  it("answers 'who is this' instead of calling it off-topic", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    expect((await t.say("who is this?")).reply?.keys).toEqual(["answer_identity", "ask_day_slot"]);
  });
});

describe("a return that was not confirmed", () => {
  it("is not written when the customer says they want the parcel after all", async () => {
    const t = setup("CUSTOMER_REFUSED");
    await t.say("cancel it");
    expect(t.state.phase).toBe("confirming");
    await t.say("I want it"); // not a yes to the return
    expect(t.state.pending).toEqual([]);
    await t.say("yes"); // must not confirm the return that was on the table before
    expect(t.writes).toEqual([]);
    await t.say("tomorrow morning");
    await t.say("yes");
    expect(t.writes.map((w) => w.type)).toEqual(["reattempt"]);
  });

  it("is not written when the customer answers no", async () => {
    const t = setup("CUSTOMER_REFUSED");
    await t.say("return it");
    await t.say("no");
    await t.say("yes");
    expect(t.writes).toEqual([]);
  });
});

describe("turning a proposed day down", () => {
  it("drops the proposal instead of repeating it", async () => {
    const t = setup("CUSTOMER_NOT_REACHABLE");
    await t.say("Saturday evening");
    expect(t.state.phase).toBe("confirming");
    // What the model returns for "no not Saturday, I am travelling": a no that names the day.
    const r = await handleMessage(t.ship, t.cfg, t.state, "no not Saturday, I am travelling", {
      now: THURSDAY_10AM,
      understand: async () => ({ nlu: { language: "en", intent: "no", day: { weekday: 6 }, slot: null, address: null, questionTopic: null, source: "llm" }, usage: null }),
      checkPincode: async () => ({ valid: true, serviceable: true }),
      execute: async () => { throw new Error("nothing may be written"); },
    });
    expect(r.state.phase).toBe("open");
    expect(r.state.pending).toEqual([]);
    expect(r.state.draft).toEqual({});
    expect(r.reply?.keys).toEqual(["declined"]);
  });
});

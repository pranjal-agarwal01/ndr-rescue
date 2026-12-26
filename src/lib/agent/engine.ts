// The conversation engine: a small state machine.
//
//   customer text -> understand() fills a form -> this file decides what happens.
//
// Rules this file enforces, whatever the model says:
//   - nothing is written to the TMS until the customer has confirmed it
//   - a pincode is checked (6 digits, serviceable) before an address is offered for confirmation
//   - a date is checked (today..+3 days IST, not Sunday) before a re-attempt is offered
//   - STOP ends the conversation for good; abuse ends it politely with no write-back
//   - every customer-facing sentence comes from a template
//
// It has no database or network code. Everything it needs from outside arrives in `deps`,
// which is why the same engine runs in production, in unit tests and in the eval harness.
import { openingLanguage } from "../language";
import type { LlmUsage } from "../nlu/llm";
import type { AddressParts, Awaiting, Nlu, NluContext } from "../nlu/schema";
import { firstName } from "../pii";
import { addressText, dayName, joiner, render, slotName, type TemplateKey, type TemplateVars } from "../templates";
import { dateProblem, istToday, nearestBookable, requestedDate } from "../time";
import type { Action, ActionType, BrandConfig, Lang, ShipmentContext, Slot } from "../types";

export type Phase = "open" | "confirming" | "resolved" | "handoff" | "closed" | "opted_out";

export interface Draft {
  date?: string | null;
  slot?: Slot | null;
  address?: Partial<AddressParts> | null;
  landmarkAsked?: boolean;
  prepaid?: boolean;
  rto?: boolean;
}

export interface ConvState {
  phase: Phase;
  language: Lang;
  awaiting: Awaiting;
  draft: Draft;
  /** Actions shown to the customer and waiting for their "yes". */
  pending: Action[];
  /** Actions written to the TMS. */
  done: Action[];
  unclear: number;
  badPincodes: number;
  reminded: boolean;
  /** Bonus: an outbound voice call placed after an unanswered reminder. */
  call?: "ringing" | "answered" | "missed";
  outcome: string | null;
  handoffReason: string | null;
}

export type WriteResult =
  | { ok: true; data?: { payment_link?: string | null } }
  | { ok: false; code: string; message?: string };

export interface EngineDeps {
  now: Date;
  understand(text: string, ctx: NluContext, conversationLanguage: string): Promise<{ nlu: Nlu; usage: LlmUsage | null }>;
  /** null means the lookup itself failed; the TMS still validates the pincode on write. */
  checkPincode(pincode: string): Promise<{ valid: boolean; serviceable: boolean } | null>;
  execute(action: Action): Promise<WriteResult>;
}

export interface EngineEvent {
  type: string;
  detail?: Record<string, unknown>;
}

export interface StepResult {
  state: ConvState;
  /** At most one outbound message per customer message. */
  reply: { text: string; keys: TemplateKey[] } | null;
  events: EngineEvent[];
  nlu: Nlu | null;
  usage: LlmUsage | null;
}

export function initialState(ship: ShipmentContext, cfg: BrandConfig, preferredLanguage: string | null): ConvState {
  return {
    phase: "open",
    language: openingLanguage(preferredLanguage, cfg.languages),
    awaiting: firstAsk(ship).awaiting,
    draft: {},
    pending: [],
    done: [],
    unclear: 0,
    badPincodes: 0,
    reminded: false,
    outcome: null,
    handoffReason: null,
  };
}

/** The question that fits the failure reason when we know nothing else yet. */
function firstAsk(ship: ShipmentContext): { key: TemplateKey; awaiting: Awaiting } {
  switch (ship.reasonCode) {
    case "ADDRESS_ISSUE": return { key: "ask_address", awaiting: "address" };
    case "CUSTOMER_REFUSED": return { key: "ask_choice_refused", awaiting: "choice" };
    case "COD_NOT_READY": return { key: "ask_choice_cod", awaiting: "choice" };
    default: return { key: "ask_day_slot", awaiting: "day_and_slot" };
  }
}

function baseVars(ship: ShipmentContext, cfg: BrandConfig): TemplateVars {
  return {
    name: firstName(ship.customerName),
    brand: ship.brand,
    item: ship.itemName,
    amount: ship.codAmount,
    support: cfg.supportContact,
    tone: cfg.tone,
  };
}

const OPENINGS: Record<string, TemplateKey> = {
  CUSTOMER_NOT_REACHABLE: "opening_CUSTOMER_NOT_REACHABLE",
  ADDRESS_ISSUE: "opening_ADDRESS_ISSUE",
  FUTURE_DELIVERY_REQUESTED: "opening_FUTURE_DELIVERY_REQUESTED",
  CUSTOMER_REFUSED: "opening_CUSTOMER_REFUSED",
  COD_NOT_READY: "opening_COD_NOT_READY",
};

export function openingMessage(ship: ShipmentContext, cfg: BrandConfig, state: ConvState): { text: string; key: TemplateKey } {
  const key = OPENINGS[ship.reasonCode] ?? "opening_GENERIC";
  return { key, text: render(key, state.language, baseVars(ship, cfg)) };
}

/**
 * Called when the customer has been silent: one reminder, then (if voice calls are on)
 * one phone call, then hand to the ops desk. Never more than that: "we don't spam".
 */
export function onSilence(ship: ShipmentContext, cfg: BrandConfig, state: ConvState, opts: { voice?: boolean } = {}): StepResult {
  const s = structuredClone(state);
  const result = (reply: StepResult["reply"], events: EngineEvent[]): StepResult => ({ state: s, reply, events, nlu: null, usage: null });
  if (s.phase !== "open" && s.phase !== "confirming") return result(null, []);
  if (!s.reminded) {
    s.reminded = true;
    return result({ text: render("reminder", s.language, baseVars(ship, cfg)), keys: ["reminder"] }, [{ type: "reminder_sent" }]);
  }
  if (opts.voice && !s.call) {
    s.call = "ringing";
    return result(null, [{ type: "voice_call_placed" }]);
  }
  if (s.call === "ringing") s.call = "missed";
  s.phase = "handoff";
  s.outcome = "no_reply";
  s.handoffReason = "no_reply";
  s.pending = [];
  return result(null, [{ type: "handoff", detail: { reason: "no_reply" } }]);
}

const hasAddress = (a: AddressParts | null): a is AddressParts => Boolean(a && (a.line1 || a.landmark || a.city || a.pincode));

export async function handleMessage(ship: ShipmentContext, cfg: BrandConfig, state: ConvState, text: string, deps: EngineDeps): Promise<StepResult> {
  const s = structuredClone(state);
  const parts: { key: TemplateKey; text: string }[] = [];
  const events: EngineEvent[] = [];
  const vars = baseVars(ship, cfg);
  const allowed = (type: ActionType) => cfg.allowedActions.includes(type);
  const say = (key: TemplateKey, extra: TemplateVars = {}) => parts.push({ key, text: render(key, s.language, { ...vars, ...extra }) });
  const finish = (nlu: Nlu | null, usage: LlmUsage | null): StepResult => ({
    state: s,
    reply: parts.length ? { text: parts.map((p) => p.text).join(" "), keys: parts.map((p) => p.key) } : null,
    events,
    nlu,
    usage,
  });

  if (s.phase === "opted_out" || !text.trim()) return finish(null, null);
  if (s.call === "ringing") s.call = "answered"; // any reply, typed or spoken, ends the ringing

  const { nlu, usage } = await deps.understand(
    text,
    { reasonCode: ship.reasonCode, awaiting: s.awaiting, today: istToday(deps.now), customerName: ship.customerName },
    s.language,
  );
  // "Not Monday" names the day being turned down, not a day to book.
  if (nlu.intent === "no") { nlu.day = null; nlu.slot = null; }
  events.push({ type: "understood", detail: { intent: nlu.intent, source: nlu.source, language: nlu.language } });
  if (nlu.language && cfg.languages.includes(nlu.language)) s.language = nlu.language;

  // ---------- helpers that end a conversation ----------
  const handoff = (reason: string, key: TemplateKey = "handoff") => {
    s.phase = "handoff";
    s.outcome = "handoff";
    s.handoffReason = reason;
    s.pending = [];
    s.awaiting = "none";
    say(key);
    events.push({ type: "handoff", detail: { reason } });
  };

  const describe = (a: Action): TemplateVars => {
    if (a.type === "reattempt") return { date: dayName(a.date, s.language), slot: slotName(a.slot, s.language) };
    if (a.type === "address_update") return { address: addressText(a, s.language) };
    return {};
  };

  const askConfirmation = (actions: Action[]) => {
    s.pending = actions;
    s.phase = "confirming";
    s.awaiting = "confirmation";
    const summary = actions.map((a) => render(`sum_${a.type}` as TemplateKey, s.language, { ...vars, ...describe(a) })).join(joiner(s.language));
    say("confirm", { summary });
    events.push({ type: "confirm_requested", detail: { actions: actions.map((a) => a.type) } });
  };

  /** Look at the draft and decide the next step: ask for what is missing, or ask for confirmation. */
  const plan = async (): Promise<void> => {
    const d = s.draft;
    const actions: Action[] = [];
    // The proposal is rebuilt from the draft every time. Dropping the old one first means a
    // later "yes" can only ever confirm what the customer was just shown.
    s.pending = [];

    if (d.rto) {
      if (!allowed("rto")) return handoff("rto_not_allowed");
      return askConfirmation([{ type: "rto", reason: /not ordered/i.test(ship.courierRemark) ? "Customer says not ordered" : "Customer does not want the order" }]);
    }

    if (d.address) {
      if (!allowed("address_update")) return handoff("address_update_not_allowed");
      const a = d.address;
      if (a.pincode) {
        const lookup = /^\d{6}$/.test(a.pincode) ? await deps.checkPincode(a.pincode) : { valid: false, serviceable: false };
        if (lookup && (!lookup.valid || !lookup.serviceable)) {
          events.push({ type: "pincode_rejected", detail: { pincode: a.pincode, reason: lookup.valid ? "not_serviceable" : "invalid" } });
          say(lookup.valid ? "pincode_unserviceable" : "pincode_invalid", { pincode: a.pincode });
          a.pincode = null;
          s.phase = "open";
          s.pending = [];
          s.awaiting = "pincode";
          // Two bad pincodes in a row: a person on the desk sorts it out faster than a loop.
          if (++s.badPincodes >= 3) handoff("pincode_not_resolved");
          return;
        }
      }
      const houseMissing = /house number/i.test(ship.courierRemark);
      const pincodeWrong = /pincode/i.test(ship.courierRemark);
      const line1 = a.line1 ?? (houseMissing ? null : ship.address.line1);
      const pincode = a.pincode ?? (pincodeWrong ? null : ship.address.pincode);
      const landmark = a.landmark ?? ship.address.landmark ?? null;
      if (!line1) { s.phase = "open"; s.awaiting = "address"; return void say("ask_house"); }
      if (!pincode) { s.phase = "open"; s.awaiting = "pincode"; return void say("ask_pincode"); }
      if (!landmark && !d.landmarkAsked) {
        d.landmarkAsked = true; // ask once; a customer with no landmark is not blocked
        s.phase = "open";
        s.awaiting = "landmark";
        return void say("ask_landmark");
      }
      actions.push({ type: "address_update", line1, landmark, city: a.city ?? ship.address.city ?? null, pincode });
    }

    if (d.prepaid) {
      if (!allowed("prepaid")) {
        d.prepaid = false;
        say("action_not_allowed");
        if (actions.length === 0 && !d.date && !d.slot) { s.phase = "open"; s.awaiting = "day_and_slot"; return void say("ask_day_slot"); }
      } else {
        actions.push({ type: "prepaid" });
      }
    }

    if (d.date || d.slot) {
      if (!allowed("reattempt")) return handoff("reattempt_not_allowed");
      if (!d.date) { s.phase = "open"; s.awaiting = "day"; return void say("ask_day", { slot: slotName(d.slot!, s.language) }); }
      // Check the day as soon as we know it, even before the slot, so a customer who asks
      // for "next week" or "Sunday" hears why not straight away.
      const problem = dateProblem(d.date, d.slot ?? null, deps.now);
      if (problem) {
        const alt = nearestBookable(d.date, d.slot ?? null, deps.now);
        if (!alt) return handoff("no_bookable_slot");
        events.push({ type: "date_adjusted", detail: { asked: d.date, problem, offered: alt.date } });
        say(problem === "sunday" ? "date_sunday" : problem === "too_far" ? "date_too_far" : "date_slot_passed");
        d.date = alt.date;
        if (d.slot) d.slot = alt.slot;
      }
      if (!d.slot) { s.phase = "open"; s.awaiting = "slot"; return void say("ask_slot", { date: dayName(d.date, s.language) }); }
      actions.push({ type: "reattempt", date: d.date, slot: d.slot });
    }

    if (actions.length > 0) return askConfirmation(actions);

    // Nothing to act on yet: ask the question that fits the failure reason.
    const ask = firstAsk(ship);
    s.phase = "open";
    s.awaiting = ask.awaiting;
    say(ask.key);
  };

  /** The customer said yes: write every pending action to the TMS, in order. */
  const commit = async (): Promise<void> => {
    const todo = s.pending;
    s.pending = [];
    for (const action of todo) {
      // A confirmation can arrive after midnight; never send a date the TMS would reject.
      if (action.type === "reattempt" && dateProblem(action.date, action.slot, deps.now)) {
        s.draft = { ...s.draft, date: action.date, slot: action.slot };
        s.phase = "open";
        return plan();
      }
      const result = await deps.execute(action);
      if (!result.ok) {
        events.push({ type: "write_failed", detail: { action: action.type, code: result.code } });
        if (result.code === "OPTED_OUT") {
          s.phase = "opted_out";
          s.outcome = "opt_out";
          parts.length = 0;
          return;
        }
        if (action.type === "reattempt" && (result.code === "SUNDAY" || result.code === "BAD_DATE")) {
          s.draft = { date: action.date, slot: action.slot };
          s.phase = "open";
          return plan();
        }
        if (action.type === "address_update" && (result.code === "BAD_PINCODE" || result.code === "NOT_SERVICEABLE")) {
          s.draft = { address: { ...action, pincode: null }, landmarkAsked: true };
          s.phase = "open";
          s.awaiting = "pincode";
          return void say(result.code === "BAD_PINCODE" ? "pincode_invalid" : "pincode_unserviceable", { pincode: action.pincode });
        }
        // We do not know that it worked, so we do not say it worked.
        return handoff(`write_failed:${action.type}:${result.code}`, "write_failed");
      }
      s.done.push(action);
      events.push({ type: "write_ok", detail: { action: action.type } });
      say(`done_${action.type}` as TemplateKey, { ...describe(action), link: result.data?.payment_link ?? "" });
    }
    s.phase = "resolved";
    s.outcome = todo.map((a) => a.type).join("+");
    s.draft = {};
    s.awaiting = "none";
    events.push({ type: "resolved", detail: { outcome: s.outcome } });
  };

  // ---------- 1. opt-out and abuse come before everything else ----------
  if (nlu.intent === "opt_out") {
    const result = await deps.execute({ type: "opt_out" });
    if (result.ok) s.done.push({ type: "opt_out" });
    // Even if the TMS call failed we stop messaging. The failed write stays in the outbox
    // and shows on the desk's timeline; it is not retried automatically.
    events.push({ type: result.ok ? "write_ok" : "write_failed", detail: { action: "opt_out", code: result.ok ? undefined : result.code } });
    s.phase = "opted_out";
    s.outcome = "opt_out";
    s.pending = [];
    s.awaiting = "none";
    say("opt_out_confirm");
    events.push({ type: "opted_out" });
    return finish(nlu, usage);
  }

  const gaveDay = Boolean(nlu.day || nlu.slot);
  const gaveAddress = hasAddress(nlu.address);
  const actionable = gaveDay || gaveAddress || ["reschedule", "address", "prepaid", "refuse", "want_delivery"].includes(nlu.intent);

  if (nlu.intent === "abuse") {
    if (s.phase === "closed") return finish(nlu, usage); // already said goodbye once
    s.phase = "closed";
    s.outcome = "closed_abuse";
    s.pending = [];
    s.awaiting = "none";
    say("abuse_close");
    events.push({ type: "closed_abuse" });
    return finish(nlu, usage);
  }

  // ---------- 2. conversations that already ended ----------
  if (s.phase === "closed" || s.phase === "handoff") {
    // We told the customer we would stop (or that a person takes over). Only a clear
    // new request re-opens the conversation.
    if (!actionable) return finish(nlu, usage);
    s.phase = "open";
    s.outcome = null;
    s.handoffReason = null;
    events.push({ type: "reopened" });
  } else if (s.phase === "resolved") {
    if (actionable && nlu.intent !== "want_delivery") {
      s.phase = "open";
      // A change to a booking starts from that booking: "make it afternoon instead"
      // keeps the day that was already agreed.
      const booked = [...s.done].reverse().find((a) => a.type === "reattempt");
      s.draft = booked?.type === "reattempt" && gaveDay && !gaveAddress ? { date: booked.date, slot: booked.slot } : {};
      events.push({ type: "reopened" });
    } else if (!["promise_request", "question", "human"].includes(nlu.intent)) {
      say("resolved_ack");
      return finish(nlu, usage);
    }
  }

  // ---------- 3. answers to a confirmation ----------
  if (s.phase === "confirming" && !gaveDay && !gaveAddress) {
    if (nlu.intent === "yes") {
      await commit();
      return finish(nlu, usage);
    }
    if (nlu.intent === "no") {
      const wasRto = s.pending.some((a) => a.type === "rto");
      s.pending = [];
      s.draft = {};
      s.phase = "open";
      if (wasRto) { s.awaiting = "day_and_slot"; say("ask_day_slot"); } // they want it after all
      else { s.awaiting = "none"; say("declined"); }
      return finish(nlu, usage);
    }
  }

  // ---------- 4. messages that never change the TMS ----------
  if (nlu.intent === "promise_request") {
    // A "yes" after this must not confirm an older proposal, so the proposal is dropped.
    s.pending = [];
    if (s.phase === "confirming") s.phase = "open";
    s.awaiting = "choice";
    say("no_promise");
    events.push({ type: "promise_declined" });
    return finish(nlu, usage);
  }
  if (nlu.intent === "human") {
    handoff("customer_asked_for_human");
    return finish(nlu, usage);
  }
  if (nlu.intent === "off_topic" || nlu.intent === "question") {
    if (nlu.intent === "off_topic") { say("off_topic"); events.push({ type: "redirected" }); }
    else say(`answer_${nlu.questionTopic ?? "other"}` as TemplateKey);
    if (s.phase === "resolved") return finish(nlu, usage);
    if (s.phase === "confirming") askConfirmation(s.pending); // repeat what is waiting for a yes
    else await plan();
    return finish(nlu, usage);
  }

  // ---------- 5. fold what the customer said into the draft ----------
  if (nlu.intent === "refuse") {
    s.draft = { rto: true };
  } else {
    if (actionable) s.draft.rto = false;
    if (nlu.day) s.draft.date = requestedDate(nlu.day, deps.now) ?? s.draft.date;
    if (nlu.slot) s.draft.slot = nlu.slot;
    if (gaveAddress) {
      const given = Object.fromEntries(Object.entries(nlu.address!).filter(([, v]) => v)) as Partial<AddressParts>;
      s.draft.address = { ...s.draft.address, ...given };
    }
    if (nlu.intent === "prepaid") s.draft.prepaid = true;
  }

  const draftEmpty = !s.draft.rto && !s.draft.address && !s.draft.prepaid && !s.draft.date && !s.draft.slot;

  if (nlu.intent === "no" && s.awaiting === "landmark" && s.draft.address) {
    // "No landmark" is a fine answer; carry on without one.
  } else if (nlu.intent === "no" && ship.reasonCode === "CUSTOMER_REFUSED" && draftEmpty) {
    s.draft = { rto: true }; // "Do you still want it?" -> "No"
  } else if ((nlu.intent === "yes" || nlu.intent === "want_delivery") && ship.reasonCode === "CUSTOMER_REFUSED" && draftEmpty) {
    s.phase = "open";
    s.pending = []; // if a return was waiting for a yes, it is off: they want the parcel
    s.awaiting = "day_and_slot"; // "Do you still want it?" -> "Yes": the only thing left to ask is when
    say("ask_day_slot");
    return finish(nlu, usage);
  } else if ((nlu.intent === "unclear" || nlu.intent === "no") && !gaveDay && !gaveAddress) {
    if (++s.unclear >= 3) handoff("not_understood");
    else if (s.phase === "confirming" && s.pending.length) askConfirmation(s.pending); // keep the proposal, ask again
    else say("ask_clarify");
    return finish(nlu, usage);
  } else if ((nlu.intent === "yes" || nlu.intent === "want_delivery") && draftEmpty && ++s.unclear >= 3) {
    // "ok", "ok", "ok" with no details: stop repeating the question and bring in a person.
    handoff("not_understood");
    return finish(nlu, usage);
  }

  await plan();
  return finish(nlu, usage);
}

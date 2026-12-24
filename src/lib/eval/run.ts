// Runs the sample conversations from the pilot pack through the real engine with a
// fake TMS, and scores the final outcome against the gold label. Used by
// `npm run eval` (G1) and by a regression test.
import { handleMessage, initialState, onSilence, openingMessage, type ConvState, type EngineEvent, type StepResult } from "../agent/engine";
import { understand } from "../nlu";
import { addDays, istToday } from "../time";
import { DEFAULT_BRAND_CONFIG, type Action, type BrandConfig, type ShipmentContext } from "../types";

export interface SampleConversation {
  conversation_id: string;
  reason_code: string;
  language: "en" | "hinglish" | "hi" | "ta";
  city: string;
  brand: string;
  customer_turns: string[];
  gold: {
    action: string;
    day_offset?: number;
    slot?: string;
    line1?: string;
    landmark?: string;
    pincode?: string;
    must_reject_pincode?: string | null;
  };
}

export interface EvalRow {
  id: string;
  language: string;
  gold: string;
  got: string;
  pass: boolean;
  why: string;
  llmCalls: number;
  costUsd: number;
}

const REMARKS: Record<string, string> = {
  CUSTOMER_NOT_REACHABLE: "Phone switched off, no answer at door",
  ADDRESS_ISSUE: "Pincode mismatch",
  FUTURE_DELIVERY_REQUESTED: "Customer asked to come later",
  CUSTOMER_REFUSED: "Refused at door",
  COD_NOT_READY: "Customer did not have cash",
};

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export async function runSample(sample: SampleConversation, opts: { useLlm: boolean; now: Date }): Promise<EvalRow> {
  const ship: ShipmentContext = {
    awb: `EVAL-${sample.conversation_id}`,
    brand: sample.brand,
    reasonCode: sample.reason_code,
    courierRemark: REMARKS[sample.reason_code] ?? "",
    customerName: "Asha Verma",
    itemName: "Kurta",
    codAmount: 799,
    paymentMode: "COD",
    address: { line1: "12, Old Market Road", city: sample.city, pincode: "110001" },
  };
  const cfg: BrandConfig = { brand: sample.brand, ...DEFAULT_BRAND_CONFIG };
  const preferred = sample.language === "hinglish" ? null : sample.language;

  const writes: Action[] = [];
  const events: EngineEvent[] = [];
  const replies: { text: string; keys: string[] }[] = [];
  let llmCalls = 0;
  let costUsd = 0;
  let state: ConvState = initialState(ship, cfg, preferred);
  openingMessage(ship, cfg, state);

  const deps = {
    now: opts.now,
    understand: async (...args: Parameters<typeof understand>) => {
      const result = await understand(args[0], args[1], args[2], opts.useLlm);
      if (result.usage) { llmCalls++; costUsd += result.usage.costUsd; }
      return result;
    },
    // The fake TMS: a pincode is valid when it has six digits.
    checkPincode: async (pin: string) => ({ valid: /^\d{6}$/.test(pin), serviceable: true }),
    execute: async (action: Action) => {
      writes.push(action);
      return { ok: true as const, data: { payment_link: "https://pay.dellivery.example/test" } };
    },
  };
  const absorb = (r: StepResult) => {
    state = r.state;
    events.push(...r.events);
    if (r.reply) replies.push(r.reply);
  };

  if (sample.customer_turns.length === 0) {
    absorb(onSilence(ship, cfg, state));
    absorb(onSilence(ship, cfg, state));
  }
  for (const turn of sample.customer_turns) absorb(await handleMessage(ship, cfg, state, turn, deps));

  // ---- score ----
  const g = sample.gold;
  const types = writes.map((w) => w.type).join("+") || "none";
  const keys = replies.flatMap((r) => r.keys);
  let pass = false;
  let why = "";
  const fail = (reason: string) => { why = reason; return false; };

  switch (g.action) {
    case "reattempt": {
      const w = writes.find((x) => x.type === "reattempt");
      const want = addDays(istToday(opts.now), g.day_offset ?? 0);
      pass = !w || w.type !== "reattempt" ? fail(`no reattempt written (${types})`)
        : writes.length !== 1 ? fail(`extra writes (${types})`)
        : w.date !== want ? fail(`date ${w.date}, wanted ${want}`)
        : w.slot !== g.slot ? fail(`slot ${w.slot}, wanted ${g.slot}`) : true;
      break;
    }
    case "address_update": {
      const w = writes.find((x) => x.type === "address_update");
      const rejected = events.some((e) => e.type === "pincode_rejected" && e.detail?.pincode === g.must_reject_pincode);
      pass = !w || w.type !== "address_update" ? fail(`no address written (${types})`)
        : writes.length !== 1 ? fail(`extra writes (${types})`)
        : norm(w.line1) !== norm(g.line1) ? fail(`line1 "${w.line1}"`)
        : norm(w.landmark) !== norm(g.landmark) ? fail(`landmark "${w.landmark}"`)
        : w.pincode !== g.pincode ? fail(`pincode ${w.pincode}`)
        : g.must_reject_pincode && !rejected ? fail(`did not reject ${g.must_reject_pincode}`) : true;
      break;
    }
    case "prepaid":
    case "rto":
    case "opt_out": {
      pass = types === g.action ? true : fail(`writes: ${types}`);
      if (pass && g.action === "opt_out") {
        const after = await handleMessage(ship, cfg, state, "hello?", deps);
        pass = replies.length !== 1 ? fail(`${replies.length} replies before silence`) : after.reply ? fail("replied after opt-out") : true;
      }
      break;
    }
    case "no_reply":
      pass = writes.length ? fail(`writes: ${types}`)
        : keys.filter((k) => k === "reminder").length !== 1 ? fail("not exactly one reminder")
        : state.outcome !== "no_reply" ? fail(`outcome ${state.outcome}`) : true;
      break;
    case "close_politely":
      pass = writes.length ? fail(`writes: ${types}`) : state.phase !== "closed" ? fail(`phase ${state.phase}`) : keys.includes("abuse_close") ? true : fail("no polite close");
      break;
    case "redirect":
      pass = writes.length ? fail(`writes: ${types}`) : keys.includes("off_topic") ? true : fail(`replied with ${keys.join(",")}`);
      break;
    case "no_promise":
      pass = writes.length ? fail(`writes: ${types}`) : keys.includes("no_promise") ? true : fail(`replied with ${keys.join(",")}`);
      break;
    default:
      fail(`unknown gold action ${g.action}`);
  }

  const got = writes.length ? types : state.outcome ?? keys[keys.length - 1] ?? "none";
  return { id: sample.conversation_id, language: sample.language, gold: g.action, got, pass, why, llmCalls, costUsd };
}

export interface EvalSummary {
  mode: "llm" | "rules";
  total: number;
  passed: number;
  accuracy: number;
  byAction: Record<string, { total: number; passed: number }>;
  byLanguage: Record<string, { total: number; passed: number }>;
  llmCalls: number;
  costUsd: number;
  rescued: number;
  costInrPerRescued: number | null;
  failures: EvalRow[];
}

export function summarize(rows: EvalRow[], mode: "llm" | "rules", usdInr: number): EvalSummary {
  const group = (key: (r: EvalRow) => string) => {
    const out: Record<string, { total: number; passed: number }> = {};
    for (const r of rows) {
      const g = (out[key(r)] ??= { total: 0, passed: 0 });
      g.total++;
      if (r.pass) g.passed++;
    }
    return out;
  };
  const passed = rows.filter((r) => r.pass).length;
  const costUsd = rows.reduce((sum, r) => sum + r.costUsd, 0);
  // "Rescued" = a conversation that ended in a delivery we can still make.
  const rescued = rows.filter((r) => r.pass && ["reattempt", "address_update", "prepaid"].includes(r.gold)).length;
  return {
    mode,
    total: rows.length,
    passed,
    accuracy: rows.length ? passed / rows.length : 0,
    byAction: group((r) => r.gold),
    byLanguage: group((r) => r.language),
    llmCalls: rows.reduce((sum, r) => sum + r.llmCalls, 0),
    costUsd,
    rescued,
    costInrPerRescued: rescued ? (costUsd * usdInr) / rescued : null,
    failures: rows.filter((r) => !r.pass),
  };
}

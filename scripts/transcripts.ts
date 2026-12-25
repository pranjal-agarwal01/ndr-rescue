// Prints agent transcripts for hand-written edge cases, with a fake TMS.
//   npx tsx --env-file-if-exists=.env.local scripts/transcripts.ts [--llm]
// Useful for reading what the agent actually says before trusting it.
import { handleMessage, initialState, openingMessage, type ConvState } from "../src/lib/agent/engine";
import { understand } from "../src/lib/nlu";
import { DEFAULT_BRAND_CONFIG, type Action, type ShipmentContext } from "../src/lib/types";

const useLlm = process.argv.includes("--llm");
const now = new Date(process.env.NOW ?? "2026-12-25T07:00:00Z"); // Friday 12:30 IST

const CASES: [reason: string, preferred: string | null, turns: string[]][] = [
  ["CUSTOMER_NOT_REACHABLE", "en", ["ok", "sunday morning", "yes"]],
  ["CUSTOMER_NOT_REACHABLE", "hi", ["aaj shaam ko aa jao", "haan"]],
  ["CUSTOMER_NOT_REACHABLE", null, ["tomorrow morning", "actually evening is better", "yes", "can you make it afternoon instead", "yes"]],
  ["ADDRESS_ISSUE", "en", ["address is correct only, just come tomorrow morning", "yes"]],
  ["ADDRESS_ISSUE", "hi", ["Flat 12, Rose Apartments, MG Road", "110016", "koi landmark nahi hai", "haan"]],
  ["ADDRESS_ISSUE", "ta", ["முகவரி தவறு. Plot 9, Lane 4, Shivaji Colony, SBI ATM அருகில், பின்கோடு 999999", "600020", "ஆம், சரி"]],
  ["COD_NOT_READY", "en", ["I will keep cash ready, come tomorrow evening", "yes"]],
  ["COD_NOT_READY", "hi", ["haan", "online kar do aur kal subah bhej do", "haan sahi hai"]],
  ["CUSTOMER_REFUSED", "en", ["Yes I want it, deliver tomorrow morning", "Yes, correct"]],
  ["CUSTOMER_REFUSED", "hi", ["Nahi chahiye", "nahi nahi, mujhe chahiye, parso dopahar ko aao", "haan"]],
  ["CUSTOMER_NOT_REACHABLE", "en", ["kitne paise dene hain?", "who is this?", "call me"]],
  ["FUTURE_DELIVERY_REQUESTED", "en", ["Deliver on 28 Dec after 5 pm", "yes", "thanks"]],
  ["CUSTOMER_NOT_REACHABLE", "en", ["you idiots, deliver it tomorrow morning", "yes"]],
  ["CUSTOMER_NOT_REACHABLE", "en", ["refund my money first", "ok deliver tomorrow evening", "yes"]],
  ["FUTURE_DELIVERY_REQUESTED", "ta", ["அடுத்த வாரம் வாருங்கள்", "ஆம்"]],
];

for (const [reasonCode, preferred, turns] of CASES) {
  const ship: ShipmentContext = { awb: "A1", brand: "Wakefit", reasonCode, courierRemark: "Phone switched off, no answer at door", customerName: "Asha Verma", itemName: "Kurta", codAmount: 399, paymentMode: "COD", address: { line1: "108, Civil Lines", city: "Mumbai", pincode: "400013" } };
  const cfg = { brand: "Wakefit", ...DEFAULT_BRAND_CONFIG };
  const writes: Action[] = [];
  let state: ConvState = initialState(ship, cfg, preferred);
  console.log(`\n=== ${reasonCode} (${preferred ?? "no language"}) ===\nAGENT: ${openingMessage(ship, cfg, state).text}`);
  for (const turn of turns) {
    const r = await handleMessage(ship, cfg, state, turn, {
      now,
      understand: (t, c, l) => understand(t, c, l, useLlm),
      checkPincode: async (pin) => ({ valid: /^\d{6}$/.test(pin), serviceable: pin !== "999999" }),
      execute: async (a) => { writes.push(a); return { ok: true, data: { payment_link: "https://pay.dellivery.example/A1" } }; },
    });
    state = r.state;
    console.log(`CUSTOMER: ${turn}\n   [${r.nlu?.intent} via ${r.nlu?.source}] AGENT: ${r.reply?.text ?? "(silent)"}`);
  }
  console.log(`   => phase=${state.phase} outcome=${state.outcome} writes=${JSON.stringify(writes)}`);
}

// The orchestrator. It connects the three outside worlds (TMS, customer channel, ops
// desk) to the engine, and is the only place where the engine's `deps` are given real
// implementations (database, TMS client, LLM).
import { handleMessage, initialState, onSilence, openingMessage, type ConvState, type EngineDeps, type EngineEvent, type StepResult } from "./agent/engine";
import { config } from "./config";
import { promiseProblem } from "./guard";
import { log } from "./log";
import { understand } from "./nlu";
import * as store from "./store";
import type { Conversation, Shipment, Tenant } from "./store";
import { TmsClient, TmsError } from "./tms/client";
import type { Action, BrandConfig, NdrEvent, ShipmentContext } from "./types";
import { executeAction } from "./writeback";

export function tmsFor(tenant: Tenant): TmsClient {
  return new TmsClient({
    baseUrl: config.tmsBaseUrl,
    apiKey: store.tenantApiKey(tenant),
    keyId: tenant.key_hash.slice(0, 16),
    limiter: store.pgLimiter,
    onAttempt: (a) => log("tms_call", { tenant_id: tenant.id, method: a.method, path: a.path.replace(/\?.*/, ""), attempt: a.attempt, status: a.status, ms: a.ms }),
  });
}

export function shipmentContext(s: Shipment): ShipmentContext {
  return {
    awb: s.awb,
    brand: s.brand,
    reasonCode: s.reason_code,
    courierRemark: s.courier_remark,
    customerName: s.customer_name ?? "",
    itemName: s.items?.[0]?.name ?? "your order",
    codAmount: Number(s.cod_amount ?? 0),
    paymentMode: s.payment_mode ?? "COD",
    address: s.address,
  };
}

// ---------- starting conversations ----------
export async function startConversation(
  tenant: Tenant, ndr: NdrEvent, source: "poll" | "webhook" | "eval" | "demo",
  brandConfigs: Map<string, BrandConfig> = new Map(), // lets the poller look each brand up once per run
): Promise<{ conversation: Conversation; messages: string[] } | null> {
  const shipment = await store.upsertShipment(tenant.id, ndr);
  const cfg = brandConfigs.get(shipment.brand) ?? (await store.getBrandConfig(shipment.brand));
  brandConfigs.set(shipment.brand, cfg);
  const ship = shipmentContext(shipment);
  const state = initialState(ship, cfg, shipment.preferred_language);

  // A customer who opted out on this shipment is never messaged again.
  if (shipment.opted_out) {
    state.phase = "opted_out";
    state.outcome = "opt_out";
  }
  const opening = state.phase === "opted_out" ? null : openingMessage(ship, cfg, state);
  const conversation = await store.createConversation({ tenantId: tenant.id, shipment, source, state, opening });
  if (!conversation) return null; // already being handled
  return { conversation, messages: opening ? [opening.text] : [] };
}

// ---------- the engine's dependencies, for real ----------
function engineDeps(tenant: Tenant, conv: Conversation, shipment: Shipment, events: EngineEvent[]): EngineDeps {
  const tms = tmsFor(tenant);
  return {
    now: new Date(),
    async understand(text, ctx, language) {
      const result = await understand(text, ctx, language);
      if (result.usage) await store.recordLlmCall(conv.id, result.usage);
      return result;
    },
    async checkPincode(pincode) {
      const cached = await store.cachedPincode(pincode);
      if (cached) return cached;
      try {
        const r = await tms.checkPincode(pincode);
        await store.savePincode(pincode, r.valid, r.serviceable);
        return { valid: r.valid, serviceable: r.serviceable };
      } catch (error) {
        // Lookup failed. The TMS validates the pincode again when the address is written.
        log("pincode_lookup_failed", { conversation_id: conv.id, code: error instanceof TmsError ? error.code : "unknown" });
        return null;
      }
    },
    async execute(action: Action) {
      const result = await executeAction(tms, store.pgWriteLog(tenant.id, conv.id), tenant.id, conv.awb, action);
      events.push({ type: "tms_write", detail: { action: action.type, payload: action, ok: result.ok, idempotency_key: result.key, deduped: result.deduped ?? false, code: result.ok ? undefined : result.code } });
      if (result.ok && result.shipment) await store.applyTmsState(shipment.id, result.shipment);
      if (action.type === "opt_out") await store.markOptedOut(shipment.id); // locally, even if the TMS call failed
      return result;
    },
  };
}

async function persist(conv: Conversation, result: StepResult, extraEvents: EngineEvent[], opts: { customerSpoke?: boolean } = {}): Promise<string[]> {
  if (result.reply) await store.addMessage(conv.id, "agent", result.reply.text, result.reply.keys);
  // Put each TMS write on the timeline where it happened: just before the engine's own
  // note about it, so "Write-back to TMS" comes before "Resolved", not after.
  const writes = [...extraEvents];
  const ordered = result.events.flatMap((e) => ((e.type === "write_ok" || e.type === "write_failed") && writes.length ? [writes.shift()!, e] : [e]));
  await store.addEvents(conv, [...ordered, ...writes]);
  await store.saveConversation(conv, result.state, { customerSpoke: opts.customerSpoke, agentSpoke: Boolean(result.reply) });
  return result.reply ? [result.reply.text] : [];
}

/**
 * Deliver one customer message and return the agent's replies, after any TMS write
 * has finished. Messages for one conversation are processed strictly one at a time.
 */
export async function customerMessage(conversationId: string, text: string, channel = "chat"): Promise<{ replies: string[]; conversation: Conversation } | null> {
  const conv = await store.lockConversation(conversationId);
  if (!conv) return null;
  try {
    await store.addMessage(conv.id, "customer", text, null, channel);

    // A person on the ops desk has taken over: record the message and stay quiet.
    if (conv.mode === "human") {
      await store.addEvents(conv, [{ type: "customer_message_for_human" }], "customer");
      await store.saveConversation(conv, conv.state, { customerSpoke: true });
      return { replies: [], conversation: conv };
    }

    const [tenant, shipment] = await Promise.all([store.getTenant(conv.tenant_id), store.getShipment(conv.shipment_id)]);
    if (!tenant || !shipment) throw new Error("conversation has no tenant or shipment");
    const cfg = await store.getBrandConfig(shipment.brand);
    const writeEvents: EngineEvent[] = [];
    const result = await handleMessage(shipmentContext(shipment), cfg, conv.state, text, engineDeps(tenant, conv, shipment, writeEvents));
    const replies = await persist(conv, result, writeEvents, { customerSpoke: true });
    log("customer_message", { conversation_id: conv.id, awb: conv.awb, intent: result.nlu?.intent, source: result.nlu?.source, phase: result.state.phase });
    return { replies, conversation: { ...conv, state: result.state } };
  } catch (error) {
    await store.unlockConversation(conv.id);
    throw error;
  }
}

// ---------- ops desk ----------
export async function takeover(conversationId: string, user: string): Promise<boolean> {
  const conv = await store.lockConversation(conversationId, 10_000);
  if (!conv) return false;
  const state: ConvState = { ...conv.state, pending: [] };
  if (state.phase === "open" || state.phase === "confirming") {
    state.phase = "handoff";
    state.handoffReason = "ops_takeover";
  }
  await store.addEvents(conv, [{ type: "human_takeover", detail: { by: user } }], user);
  await store.saveConversation(conv, state, { mode: "human", assignedTo: user });
  return true;
}

export async function release(conversationId: string, user: string): Promise<boolean> {
  const conv = await store.lockConversation(conversationId, 10_000);
  if (!conv) return false;
  // Hand back to the agent with a clean slate; the customer's next message starts fresh.
  const state: ConvState = { ...conv.state, phase: conv.state.phase === "handoff" ? "open" : conv.state.phase, pending: [], draft: {}, awaiting: "none", unclear: 0, handoffReason: null, outcome: conv.state.phase === "handoff" ? null : conv.state.outcome };
  await store.addEvents(conv, [{ type: "handed_back_to_agent", detail: { by: user } }], user);
  await store.saveConversation(conv, state, { mode: "agent", assignedTo: null });
  return true;
}

export async function opsMessage(conversationId: string, user: string, text: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const problem = promiseProblem(text);
  if (problem) return { ok: false, error: problem };
  const conv = await store.lockConversation(conversationId, 10_000);
  if (!conv) return { ok: false, error: "Conversation is busy, try again." };
  if (conv.state.phase === "opted_out") {
    await store.unlockConversation(conv.id);
    return { ok: false, error: "This customer opted out. They must not be messaged." };
  }
  await store.addMessage(conv.id, "ops", text);
  await store.addEvents(conv, [{ type: "ops_message", detail: { by: user } }], user);
  await store.saveConversation(conv, conv.state, { agentSpoke: true });
  return { ok: true };
}

/** A person on the desk performs a write-back. Same pipeline, same idempotency. */
export async function opsAction(conversationId: string, user: string, action: Action): Promise<{ ok: boolean; error?: string }> {
  const conv = await store.lockConversation(conversationId, 10_000);
  if (!conv) return { ok: false, error: "Conversation is busy, try again." };
  try {
    const [tenant, shipment] = await Promise.all([store.getTenant(conv.tenant_id), store.getShipment(conv.shipment_id)]);
    if (!tenant || !shipment) throw new Error("conversation has no tenant or shipment");
    const events: EngineEvent[] = [];
    const result = await engineDeps(tenant, conv, shipment, events).execute(action);
    const state: ConvState = structuredClone(conv.state);
    if (result.ok) {
      state.done.push(action);
      state.pending = [];
      state.phase = action.type === "opt_out" ? "opted_out" : "resolved";
      state.outcome = action.type;
      state.handoffReason = null;
    }
    await store.addEvents(conv, events, user);
    await store.saveConversation(conv, state);
    return result.ok ? { ok: true } : { ok: false, error: `TMS refused: ${result.code}` };
  } catch (error) {
    await store.unlockConversation(conv.id);
    throw error;
  }
}

/** Ring the customer now (used from the console to try the voice channel without waiting). */
export async function placeCall(conversationId: string, user: string): Promise<boolean> {
  const conv = await store.lockConversation(conversationId, 10_000);
  if (!conv) return false;
  if (conv.state.phase === "opted_out") { await store.unlockConversation(conv.id); return false; }
  const state: ConvState = { ...conv.state, call: "ringing" };
  await store.addMessage(conv.id, "system", "Voice call from Dellivery", null, "voice");
  await store.addEvents(conv, [{ type: "voice_call_placed", detail: { by: user } }], user);
  await store.saveConversation(conv, state);
  return true;
}

export async function opsClose(conversationId: string, user: string, note: string): Promise<boolean> {
  const conv = await store.lockConversation(conversationId, 10_000);
  if (!conv) return false;
  const state: ConvState = { ...conv.state, phase: "closed", pending: [], outcome: conv.state.outcome ?? "closed_by_ops" };
  await store.addEvents(conv, [{ type: "closed_by_ops", detail: { by: user, note } }], user);
  await store.saveConversation(conv, state);
  return true;
}

// ---------- background work (called once a minute) ----------
/** Send the single reminder, or hand a silent conversation to the ops desk. */
export async function processNudges(limit = 150): Promise<number> {
  let done = 0;
  for (const id of await store.dueNudges(limit)) {
    const conv = await store.lockConversation(id, 0);
    if (!conv) continue;
    try {
      const shipment = await store.getShipment(conv.shipment_id);
      if (!shipment) { await store.unlockConversation(id); continue; }
      const cfg = await store.getBrandConfig(shipment.brand);
      const result = onSilence(shipmentContext(shipment), cfg, conv.state, { voice: config.voiceCallsEnabled });
      if (result.events.some((e) => e.type === "voice_call_placed")) await store.addMessage(conv.id, "system", "Voice call from Dellivery", null, "voice");
      await persist(conv, result, []);
      done++;
    } catch (error) {
      await store.unlockConversation(id);
      log("nudge_failed", { conversation_id: id, error: error instanceof Error ? error.message : "unknown" });
    }
  }
  return done;
}

/**
 * Poll the TMS NDR feed for our own tenant. The webhook is faster but drops events
 * (kick-off call), so polling is the source of truth. A few pages per run keeps us
 * well inside the rate limit; the page cursor is stored, so runs pick up where the
 * last one stopped.
 */
export async function pollNdrFeed(maxPages = 3): Promise<{ pages: number; started: number }> {
  const tenant = await store.primaryTenant();
  const tms = tmsFor(tenant);
  let page: number | null = await store.getSyncPage(tenant.id);
  let pages = 0;
  let started = 0;
  const brandConfigs = new Map<string, BrandConfig>();
  while (page && pages < maxPages) {
    const result = await tms.listNdr({ status: "open", page });
    // Most NDRs on a page are already known after the first sync: skip them with one query.
    const known = await store.awbsWithConversation(tenant.id, result.data.map((n) => n.awb));
    for (const ndr of result.data) {
      if (known.has(ndr.awb)) continue;
      if (await startConversation(tenant, ndr, "poll", brandConfigs)) started++;
    }
    pages++;
    page = result.next_page;
    await store.setSyncPage(tenant.id, page, result.total);
  }
  return { pages, started };
}

/** Handle one webhook delivery. The payload shape is not documented, so accept the common ones. */
export async function ingestWebhook(body: unknown): Promise<boolean> {
  const b = (body ?? {}) as Record<string, unknown>;
  const candidate = (b.data ?? b.ndr ?? b.payload ?? b) as Partial<NdrEvent>;
  if (!candidate?.awb) return false;
  const tenant = await store.primaryTenant();
  // If the event is not a full NDR, fetch it. The TMS stays the source of truth.
  const ndr = candidate.customer && candidate.address && candidate.reason_code ? (candidate as NdrEvent) : await tmsFor(tenant).getNdr(candidate.awb);
  if (!ndr) return false;
  return Boolean(await startConversation(tenant, ndr, "webhook"));
}

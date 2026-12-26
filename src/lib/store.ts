// All SQL lives here. Each function is one small query (or one short transaction).
import type { ConvState, EngineEvent } from "./agent/engine";
import { decrypt, encrypt, randomToken, sha256 } from "./crypto";
import { config } from "./config";
import { sql } from "./db";
import type { LlmUsage } from "./nlu/llm";
import type { RateLimiter, TmsShipment } from "./tms/client";
import { DEFAULT_BRAND_CONFIG, type Action, type ActionType, type BrandConfig, type Lang, type NdrEvent } from "./types";
import type { WriteLog, WriteRecord } from "./writeback";

export interface Tenant { id: string; name: string; kind: "primary" | "eval"; key_hash: string; key_cipher: string }

export interface Shipment {
  id: string; tenant_id: string; awb: string; ndr_id: string | null; brand: string; reason_code: string;
  courier_remark: string; attempt_no: number | null; attempted_at: Date | null; payment_mode: string | null;
  cod_amount: string | null; customer_name: string | null; customer_phone: string | null;
  preferred_language: string | null; address: NdrEvent["address"]; items: NonNullable<NdrEvent["items"]>;
  tms_status: string | null; opted_out: boolean;
}

export type ConvStatus = "active" | "needs_human" | "resolved" | "closed" | "opted_out";

export interface Conversation {
  id: string; tenant_id: string; shipment_id: string; awb: string; source: string; status: ConvStatus;
  mode: "agent" | "human"; language: Lang; state: ConvState; outcome: string | null; handoff_reason: string | null;
  assigned_to: string | null; chat_token: string; started_at: Date; first_reply_at: Date | null;
  last_customer_at: Date | null; last_agent_at: Date | null; resolved_at: Date | null; nudge_at: Date | null;
}

export interface Message { id: string; conversation_id: string; sender: "agent" | "customer" | "ops" | "system"; text: string; template_keys: string[] | null; channel: string; created_at: Date }

// ---------- tenants ----------
export async function upsertTenant(apiKey: string, name: string, kind: Tenant["kind"]): Promise<Tenant> {
  const hash = sha256(apiKey);
  const [row] = await sql()<Tenant[]>`
    insert into tenants (name, kind, key_hash, key_cipher) values (${name}, ${kind}, ${hash}, ${encrypt(apiKey)})
    on conflict (key_hash) do update set
      -- our own key may first have been seen through the eval hook; promote it, never demote
      kind = case when excluded.kind = 'primary' then 'primary' else tenants.kind end,
      name = case when excluded.kind = 'primary' then excluded.name else tenants.name end
    returning id, name, kind, key_hash, key_cipher`;
  return row;
}

/** A key the TMS rejected should leave nothing behind: drop its tenant if it owns no shipments. */
export async function forgetUnusedTenant(id: string): Promise<void> {
  await sql()`delete from tenants t where t.id = ${id} and t.kind = 'eval' and not exists (select 1 from shipments s where s.tenant_id = t.id)`;
}

let primary: Tenant | null = null;
export async function primaryTenant(): Promise<Tenant> {
  primary ??= await upsertTenant(config.tmsApiKey, "Dellivery pilot", "primary");
  return primary;
}

export async function getTenant(id: string): Promise<Tenant | null> {
  const [row] = await sql()<Tenant[]>`select id, name, kind, key_hash, key_cipher from tenants where id = ${id}`;
  return row ?? null;
}

export const tenantApiKey = (tenant: Tenant) => decrypt(tenant.key_cipher);

// ---------- rate limiting ----------
/** Token bucket stored in Postgres, so every serverless instance shares one budget per TMS key. */
export const pgLimiter: RateLimiter = {
  async acquire(keyId: string) {
    for (;;) {
      const [{ wait }] = await sql()<{ wait: number }[]>`select take_token(${keyId}) as wait`;
      if (wait === 0) return;
      await new Promise((resolve) => setTimeout(resolve, Math.min(wait, 5_000)));
    }
  },
};

// ---------- shipments ----------
export async function upsertShipment(tenantId: string, ndr: NdrEvent): Promise<Shipment> {
  const [row] = await sql()<Shipment[]>`
    insert into shipments (tenant_id, awb, ndr_id, brand, reason_code, courier_remark, attempt_no, attempted_at,
      payment_mode, cod_amount, customer_name, customer_phone, preferred_language, address, items)
    values (${tenantId}, ${ndr.awb}, ${ndr.ndr_id}, ${ndr.brand}, ${ndr.reason_code}, ${ndr.courier_remark ?? ""},
      ${ndr.attempt_no ?? null}, ${ndr.attempted_at ?? null}, ${ndr.payment_mode ?? null}, ${ndr.cod_amount ?? null},
      ${ndr.customer.name}, ${ndr.customer.phone}, ${ndr.customer.preferred_language},
      ${sql().json(ndr.address)}, ${sql().json(ndr.items ?? [])})
    on conflict (tenant_id, awb) do update set
      ndr_id = excluded.ndr_id, reason_code = excluded.reason_code, courier_remark = excluded.courier_remark,
      attempt_no = excluded.attempt_no, attempted_at = excluded.attempted_at, updated_at = now()
    returning *`;
  return row;
}

export async function getShipment(id: string): Promise<Shipment | null> {
  const [row] = await sql()<Shipment[]>`select * from shipments where id = ${id}`;
  return row ?? null;
}

/** Keep our copy of the shipment in step with what the TMS returned after a write. */
export async function applyTmsState(shipmentId: string, s: TmsShipment): Promise<void> {
  await sql()`
    update shipments set tms_status = ${s.status}, payment_mode = ${s.payment_mode}, opted_out = ${s.opted_out},
      address = ${sql().json(s.address)}, updated_at = now()
    where id = ${shipmentId}`;
}

export async function markOptedOut(shipmentId: string): Promise<void> {
  await sql()`update shipments set opted_out = true, updated_at = now() where id = ${shipmentId}`;
}

// ---------- brand config ----------
export async function getBrandConfig(brand: string): Promise<BrandConfig> {
  const [row] = await sql()<{ tone: BrandConfig["tone"]; allowed_actions: ActionType[]; languages: Lang[]; support_contact: string }[]>`
    select tone, allowed_actions, languages, support_contact from brand_config where brand = ${brand}`;
  if (!row) return { brand, ...DEFAULT_BRAND_CONFIG };
  return { brand, tone: row.tone, allowedActions: row.allowed_actions, languages: row.languages, supportContact: row.support_contact };
}

// ---------- conversations ----------
export function statusOf(state: ConvState): ConvStatus {
  switch (state.phase) {
    case "handoff": return "needs_human";
    case "resolved": return "resolved";
    case "closed": return "closed";
    case "opted_out": return "opted_out";
    default: return "active";
  }
}

function nudgeAt(state: ConvState, mode: string): Date | null {
  if (mode !== "agent" || (state.phase !== "open" && state.phase !== "confirming")) return null;
  // First silence -> reminder. After that -> voice call or hand-off. A ringing call is given 15 minutes.
  const minutes = state.call === "ringing" ? 15 : state.reminded ? config.handoffAfterMinutes : config.reminderAfterMinutes;
  return new Date(Date.now() + minutes * 60_000);
}

/**
 * Create a conversation, its first message and its first timeline events in ONE
 * statement (data-modifying CTEs), so it is atomic and costs a single round trip.
 * Returns null when a pilot conversation already exists for the shipment.
 */
export async function createConversation(input: {
  tenantId: string; shipment: Shipment; source: string; state: ConvState;
  opening: { text: string; key: string } | null;
}): Promise<Conversation | null> {
  const { tenantId, shipment, source, state, opening } = input;
  const s = sql();
  const received = { reason_code: shipment.reason_code, courier_remark: shipment.courier_remark, attempt_no: shipment.attempt_no, source };
  const started = { language: state.language, template: opening?.key ?? null };
  const [conv] = await s<Conversation[]>`
    with conv as (
      insert into conversations (tenant_id, shipment_id, awb, source, status, language, state, outcome, chat_token, last_agent_at, nudge_at)
      values (${tenantId}, ${shipment.id}, ${shipment.awb}, ${source}, ${statusOf(state)}, ${state.language}, ${s.json(state as never)},
        ${state.outcome}, ${randomToken()}, ${opening ? new Date() : null}, ${opening ? nudgeAt(state, "agent") : null})
      on conflict do nothing
      returning *
    ), first_message as (
      insert into messages (conversation_id, sender, text, template_keys)
      select id, 'agent', ${opening?.text ?? ""}, ${opening ? [opening.key] : []}::text[] from conv where ${opening !== null}
    ), first_events as (
      insert into events (tenant_id, shipment_id, conversation_id, awb, type, actor, detail)
      select conv.tenant_id, conv.shipment_id, conv.id, conv.awb, e.type, e.actor, e.detail
      from conv cross join (values
        (1, 'ndr_received', 'tms', ${s.json(received)}::jsonb),
        (2, 'conversation_started', 'agent', ${s.json(started)}::jsonb)
      ) as e (ord, type, actor, detail)
      where e.ord = 1 or ${opening !== null}
      order by e.ord
    )
    select * from conv`;
  return conv ?? null;
}

/** Which of these AWBs already have a pilot conversation? One query for a whole page of NDRs. */
export async function awbsWithConversation(tenantId: string, awbs: string[]): Promise<Set<string>> {
  if (awbs.length === 0) return new Set();
  const rows = await sql()<{ awb: string }[]>`
    select awb from conversations where tenant_id = ${tenantId} and source <> 'eval' and awb = any(${awbs}::text[])`;
  return new Set(rows.map((r) => r.awb));
}

export async function getConversation(id: string): Promise<Conversation | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await sql()<Conversation[]>`select * from conversations where id = ${id}`;
  return row ?? null;
}

export async function getConversationByToken(token: string): Promise<Conversation | null> {
  const [row] = await sql()<Conversation[]>`select * from conversations where chat_token = ${token}`;
  return row ?? null;
}

/** The one pilot (non-eval) conversation for a shipment, if it has been started. */
export async function getPilotConversation(tenantId: string, awb: string): Promise<Conversation | null> {
  const [row] = await sql()<Conversation[]>`select * from conversations where tenant_id = ${tenantId} and awb = ${awb} and source <> 'eval'`;
  return row ?? null;
}

/**
 * Take a short lease on a conversation so two messages are never processed at once.
 * Waits up to `waitMs` for the current holder to finish.
 */
export async function lockConversation(id: string, waitMs = 45_000): Promise<Conversation | null> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const [row] = await sql()<Conversation[]>`
      update conversations set lock_until = now() + interval '90 seconds'
      where id = ${id} and (lock_until is null or lock_until < now())
      returning *`;
    if (row) return row;
    if (Date.now() > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export async function unlockConversation(id: string): Promise<void> {
  await sql()`update conversations set lock_until = null where id = ${id}`;
}

/** Save the engine's new state and release the lease. */
export async function saveConversation(conv: Conversation, state: ConvState, opts: { customerSpoke?: boolean; agentSpoke?: boolean; mode?: "agent" | "human"; assignedTo?: string | null } = {}): Promise<void> {
  const mode = opts.mode ?? conv.mode;
  const status = statusOf(state);
  const now = new Date();
  await sql()`
    update conversations set
      state = ${sql().json(state as never)}, status = ${status}, language = ${state.language}, outcome = ${state.outcome},
      handoff_reason = ${state.handoffReason}, mode = ${mode},
      assigned_to = ${opts.assignedTo === undefined ? conv.assigned_to : opts.assignedTo},
      first_reply_at = coalesce(first_reply_at, ${opts.customerSpoke ? now : null}),
      last_customer_at = ${opts.customerSpoke ? now : conv.last_customer_at},
      last_agent_at = ${opts.agentSpoke ? now : conv.last_agent_at},
      resolved_at = ${status === "active" || status === "needs_human" ? null : conv.resolved_at ?? now},
      nudge_at = ${nudgeAt(state, mode)},
      lock_until = null
    where id = ${conv.id}`;
}

// ---------- messages and timeline ----------
export async function addMessage(conversationId: string, sender: Message["sender"], text: string, keys: string[] | null = null, channel = "chat"): Promise<Message> {
  const [row] = await sql()<Message[]>`
    insert into messages (conversation_id, sender, text, template_keys, channel)
    values (${conversationId}, ${sender}, ${text}, ${keys}::text[], ${channel}) returning *`;
  return row;
}

export async function listMessages(conversationId: string, afterId = "0"): Promise<Message[]> {
  return sql()<Message[]>`select * from messages where conversation_id = ${conversationId} and id > ${afterId} order by id`;
}

export async function addEvents(conv: Pick<Conversation, "id" | "tenant_id" | "shipment_id" | "awb">, events: EngineEvent[], actor = "agent"): Promise<void> {
  if (events.length === 0) return;
  const rows = events.map((e) => ({
    tenant_id: conv.tenant_id, shipment_id: conv.shipment_id, conversation_id: conv.id, awb: conv.awb,
    // sql().json marks the value as JSON. A plain JSON.stringify here would be encoded a
    // second time by the driver and stored as a string instead of an object.
    type: e.type, actor, detail: sql().json((e.detail ?? {}) as never),
  }));
  await sql()`insert into events ${sql()(rows, "tenant_id", "shipment_id", "conversation_id", "awb", "type", "actor", "detail")}`;
}

export async function recordLlmCall(conversationId: string, u: LlmUsage): Promise<void> {
  await sql()`
    insert into llm_calls (conversation_id, model, input_tokens, output_tokens, cost_usd, latency_ms, ok, error)
    values (${conversationId}, ${u.model}, ${u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens}, ${u.outputTokens}, ${u.costUsd}, ${u.latencyMs}, ${u.ok}, ${u.error ?? null})`;
}

// ---------- pincode cache ----------
export async function cachedPincode(pincode: string): Promise<{ valid: boolean; serviceable: boolean } | null> {
  const [row] = await sql()<{ valid: boolean; serviceable: boolean }[]>`
    select valid, serviceable from pincodes where pincode = ${pincode} and checked_at > now() - interval '7 days'`;
  return row ?? null;
}

export async function savePincode(pincode: string, valid: boolean, serviceable: boolean): Promise<void> {
  await sql()`
    insert into pincodes (pincode, valid, serviceable) values (${pincode}, ${valid}, ${serviceable})
    on conflict (pincode) do update set valid = excluded.valid, serviceable = excluded.serviceable, checked_at = now()`;
}

// ---------- TMS write outbox ----------
export function pgWriteLog(tenantId: string, conversationId: string | null): WriteLog {
  return {
    async latest(awb, type) {
      const [row] = await sql()<{ idempotency_key: string; payload: Action; response: TmsShipment | null }[]>`
        select idempotency_key, payload, response from tms_writes
        where tenant_id = ${tenantId} and awb = ${awb} and action = ${type} and status = 'succeeded'
        order by updated_at desc, id desc limit 1`;
      return row ? { key: row.idempotency_key, action: row.payload, response: row.response } : null;
    },
    async begin(key: string, awb: string, action: Action): Promise<WriteRecord> {
      const [row] = await sql()<{ status: WriteRecord["status"]; response: TmsShipment | null; last_error: string | null }[]>`
        insert into tms_writes (tenant_id, conversation_id, awb, action, payload, idempotency_key, attempts)
        values (${tenantId}, ${conversationId}, ${awb}, ${action.type}, ${sql().json(action as never)}, ${key}, 1)
        on conflict (tenant_id, idempotency_key) do update set attempts = tms_writes.attempts + 1, updated_at = now()
        returning status, response, last_error`;
      return { status: row.status, response: row.response, lastError: row.last_error };
    },
    async finish(key, status, response, error) {
      await sql()`
        update tms_writes set status = ${status}, response = ${response ? sql().json(response as never) : null}, last_error = ${error}, updated_at = now()
        where tenant_id = ${tenantId} and idempotency_key = ${key}`;
    },
  };
}

// ---------- polling state ----------
export async function getSyncPage(tenantId: string): Promise<number> {
  const [row] = await sql()<{ next_page: number }[]>`
    insert into sync_state (tenant_id) values (${tenantId}) on conflict (tenant_id) do update set last_run_at = now() returning next_page`;
  return row.next_page;
}

export async function setSyncPage(tenantId: string, nextPage: number | null, total: number): Promise<void> {
  await sql()`
    update sync_state set next_page = ${nextPage ?? 1}, ndr_total = ${total}, last_run_at = now(),
      full_syncs = full_syncs + ${nextPage ? 0 : 1}
    where tenant_id = ${tenantId}`;
}

/** Conversations whose silence timer has fired. */
export async function dueNudges(limit: number): Promise<string[]> {
  const rows = await sql()<{ id: string }[]>`
    select id from conversations
    where nudge_at <= now() and mode = 'agent' and status = 'active'
    order by nudge_at limit ${limit}`;
  return rows.map((r) => r.id);
}

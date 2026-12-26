// Read-side queries for the ops console: the live list, one conversation, and the numbers.
import { config } from "./config";
import { sql } from "./db";
import { maskPhone } from "./pii";

export interface ListFilters { scope: string; status: string; reason: string; language: string; brand: string; q: string; page: number }
const PAGE_SIZE = 40;

function scopeFilter(scope: string) {
  const s = sql();
  if (scope === "eval") return s`c.source = 'eval'`;
  if (scope === "all") return s`true`;
  return s`c.source <> 'eval'`; // the pilot: polled, webhook and test conversations
}

export async function listConversations(f: ListFilters) {
  const s = sql();
  const where = s`
    ${scopeFilter(f.scope)}
    ${f.reason ? s`and sh.reason_code = ${f.reason}` : s``}
    ${f.language ? s`and c.language = ${f.language}` : s``}
    ${f.brand ? s`and sh.brand = ${f.brand}` : s``}
    ${f.q ? s`and (c.awb ilike ${"%" + f.q + "%"} or sh.customer_name ilike ${"%" + f.q + "%"})` : s``}`;

  const [rows, counts] = await Promise.all([
    s`
      select c.id, c.awb, c.status, c.mode, c.language, c.outcome, c.handoff_reason, c.source, c.assigned_to,
        c.started_at, c.last_customer_at, c.last_agent_at,
        sh.brand, sh.reason_code, sh.customer_name, sh.address->>'city' as city,
        last.text as last_text, last.sender as last_sender,
        (select w.payload from tms_writes w where w.conversation_id = c.id and w.action = 'reattempt' and w.status = 'succeeded'
          order by w.id desc limit 1) as reattempt
      from conversations c
      join shipments sh on sh.id = c.shipment_id
      left join lateral (select text, sender from messages m where m.conversation_id = c.id order by m.id desc limit 1) last on true
      where ${where} ${f.status ? s`and c.status = ${f.status}` : s``}
      order by greatest(c.last_customer_at, c.last_agent_at, c.started_at) desc
      limit ${PAGE_SIZE} offset ${(Math.max(1, f.page) - 1) * PAGE_SIZE}`,
    s<{ status: string; n: number }[]>`
      select c.status, count(*)::int as n from conversations c join shipments sh on sh.id = c.shipment_id
      where ${where} group by c.status`,
  ]);
  return { rows, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), pageSize: PAGE_SIZE };
}

export async function conversationDetail(id: string) {
  const s = sql();
  const [conv] = await s`
    select c.id, c.awb, c.status, c.mode, c.language, c.outcome, c.handoff_reason, c.source, c.assigned_to, c.chat_token,
      c.started_at, c.first_reply_at, c.resolved_at, c.nudge_at, c.state,
      sh.id as shipment_id, sh.brand, sh.reason_code, sh.courier_remark, sh.attempt_no, sh.attempted_at, sh.payment_mode,
      sh.cod_amount, sh.customer_name, sh.customer_phone, sh.preferred_language, sh.address, sh.items, sh.tms_status, sh.opted_out
    from conversations c join shipments sh on sh.id = c.shipment_id where c.id = ${id}`;
  if (!conv) return null;
  const [messages, events, writes] = await Promise.all([
    s`select id, sender, text, channel, created_at from messages where conversation_id = ${id} order by id`,
    // The timeline is per shipment, so it also shows earlier conversations about the same parcel.
    s`select id, type, actor, detail, created_at, conversation_id from events where shipment_id = ${conv.shipment_id} order by id`,
    s`select id, action, payload, status, attempts, last_error, idempotency_key, created_at, updated_at from tms_writes where conversation_id = ${id} order by id`,
  ]);
  // The desk sees a masked phone number; the full number never leaves the server.
  const { customer_phone, ...rest } = conv;
  return { conversation: { ...rest, customer_phone_masked: maskPhone(customer_phone) }, messages, events, writes };
}

export async function metrics(scope: string) {
  const s = sql();
  const scoped = scopeFilter(scope);
  const rescued = s`(c.status = 'resolved' and c.outcome ~ '(reattempt|address_update|prepaid)')`;
  const [[totals], byReason, byLanguage, [cost]] = await Promise.all([
    s`
      select
        count(*)::int as contacted,
        count(c.first_reply_at)::int as replied,
        count(*) filter (where c.status = 'resolved')::int as resolved,
        count(*) filter (where ${rescued})::int as rescued,
        count(*) filter (where c.status = 'resolved' and c.outcome ~ 'rto')::int as rto_confirmed,
        count(*) filter (where c.status = 'needs_human')::int as needs_human,
        count(*) filter (where c.status = 'opted_out')::int as opted_out,
        count(*) filter (where c.status = 'active')::int as active,
        count(*) filter (where c.outcome = 'no_reply')::int as no_reply,
        extract(epoch from percentile_cont(0.5) within group (order by c.resolved_at - c.started_at) filter (where c.status = 'resolved'))::int as median_resolve_seconds,
        count(*) filter (where c.started_at - sh.attempted_at <= interval '30 minutes')::int as within_30_min
      from conversations c join shipments sh on sh.id = c.shipment_id where ${scoped}`,
    s`
      select sh.reason_code as key, count(*)::int as contacted, count(c.first_reply_at)::int as replied, count(*) filter (where ${rescued})::int as rescued
      from conversations c join shipments sh on sh.id = c.shipment_id where ${scoped} group by 1 order by 2 desc`,
    s`
      select c.language as key, count(*)::int as contacted, count(c.first_reply_at)::int as replied, count(*) filter (where ${rescued})::int as rescued
      from conversations c join shipments sh on sh.id = c.shipment_id where ${scoped} group by 1 order by 2 desc`,
    s`
      select
        coalesce((select sum(l.cost_usd) from llm_calls l join conversations c on c.id = l.conversation_id where ${scoped}), 0)::float as llm_usd,
        coalesce((select count(*) from llm_calls l join conversations c on c.id = l.conversation_id where ${scoped}), 0)::int as llm_calls,
        coalesce((select count(*) from messages m join conversations c on c.id = m.conversation_id
                  where ${scoped} and m.sender = 'agent' and (m.template_keys[1] like 'opening%' or m.template_keys[1] = 'reminder')), 0)::int as template_messages`,
  ]);
  const llmInr = cost.llm_usd * config.usdInr;
  const messagingInr = cost.template_messages * config.whatsappInrPerTemplate;
  return {
    totals,
    byReason,
    byLanguage,
    cost: {
      llmCalls: cost.llm_calls,
      llmInr,
      templateMessages: cost.template_messages,
      messagingInr,
      totalInr: llmInr + messagingInr,
      perRescuedInr: totals.rescued ? (llmInr + messagingInr) / totals.rescued : null,
      usdInr: config.usdInr,
      whatsappInrPerTemplate: config.whatsappInrPerTemplate,
    },
  };
}

export async function listBrands() {
  return sql()`
    select b.brand, coalesce(cfg.tone, 'friendly') as tone,
      coalesce(cfg.allowed_actions, '{reattempt,address_update,prepaid,rto,opt_out}') as allowed_actions,
      coalesce(cfg.languages, '{en,hinglish,hi,ta}') as languages,
      coalesce(cfg.support_contact, 'Dellivery support, 1800-000-0000 (9 am to 9 pm)') as support_contact
    from (select distinct brand from shipments union select brand from brand_config) b
    left join brand_config cfg on cfg.brand = b.brand order by b.brand`;
}

export async function saveBrand(b: { brand: string; tone: string; allowed_actions: string[]; languages: string[]; support_contact: string }) {
  await sql()`
    insert into brand_config (brand, tone, allowed_actions, languages, support_contact)
    values (${b.brand}, ${b.tone}, ${b.allowed_actions}::text[], ${b.languages}::text[], ${b.support_contact})
    on conflict (brand) do update set tone = excluded.tone, allowed_actions = excluded.allowed_actions,
      languages = excluded.languages, support_contact = excluded.support_contact, updated_at = now()`;
}

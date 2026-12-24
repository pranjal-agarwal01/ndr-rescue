-- NDR Rescue schema.
-- Everything lives in its own schema ("ndr") that Supabase's public Data API does not
-- expose. Only the server connects, as a dedicated least-privilege role (see 002).

create schema if not exists ndr;

-- One row per TMS API key. Our own key is the "primary" tenant; keys handed to the
-- eval hooks become "eval" tenants, each with its own rate-limit bucket.
create table ndr.tenants (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  kind        text not null default 'eval' check (kind in ('primary', 'eval')),
  key_hash    text not null unique,          -- sha256 of the TMS key, safe to log
  key_cipher  text not null,                 -- the key itself, AES-256-GCM encrypted
  created_at  timestamptz not null default now()
);

create table ndr.shipments (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references ndr.tenants (id) on delete cascade,
  awb                text not null,
  ndr_id             text,
  brand              text not null,
  reason_code        text not null,
  courier_remark     text not null default '',
  attempt_no         int,
  attempted_at       timestamptz,
  payment_mode       text,
  cod_amount         numeric,
  customer_name      text,
  customer_phone     text,
  preferred_language text,
  address            jsonb not null,
  items              jsonb not null default '[]',
  tms_status         text,
  opted_out          boolean not null default false,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, awb)
);

create table ndr.conversations (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references ndr.tenants (id) on delete cascade,
  shipment_id      uuid not null references ndr.shipments (id) on delete cascade,
  awb              text not null,
  source           text not null check (source in ('poll', 'webhook', 'eval', 'demo')),
  -- active: agent is talking. needs_human: waiting for the ops desk.
  status           text not null check (status in ('active', 'needs_human', 'resolved', 'closed', 'opted_out')),
  mode             text not null default 'agent' check (mode in ('agent', 'human')),
  language         text not null,
  state            jsonb not null,           -- the engine's ConvState
  outcome          text,
  handoff_reason   text,
  assigned_to      text,
  chat_token       text not null unique,     -- unguessable id in the customer chat link
  started_at       timestamptz not null default now(),
  first_reply_at   timestamptz,
  last_customer_at timestamptz,
  last_agent_at    timestamptz,
  resolved_at      timestamptz,
  nudge_at         timestamptz,              -- when the silence timer fires (null = no timer)
  lock_until       timestamptz               -- lease that serialises work on one conversation
);
create index conversations_list_idx on ndr.conversations (tenant_id, status, started_at desc);
create index conversations_nudge_idx on ndr.conversations (nudge_at) where nudge_at is not null;
create index conversations_shipment_idx on ndr.conversations (shipment_id);

create table ndr.messages (
  id              bigint generated always as identity primary key,
  conversation_id uuid not null references ndr.conversations (id) on delete cascade,
  sender          text not null check (sender in ('agent', 'customer', 'ops', 'system')),
  text            text not null,
  template_keys   text[],
  channel         text not null default 'chat',
  created_at      timestamptz not null default now()
);
create index messages_conversation_idx on ndr.messages (conversation_id, id);

-- The per-shipment timeline: every event, in order, with who caused it.
create table ndr.events (
  id              bigint generated always as identity primary key,
  tenant_id       uuid not null references ndr.tenants (id) on delete cascade,
  shipment_id     uuid references ndr.shipments (id) on delete cascade,
  conversation_id uuid references ndr.conversations (id) on delete cascade,
  awb             text,
  type            text not null,
  actor           text not null default 'agent',
  detail          jsonb not null default '{}',
  created_at      timestamptz not null default now()
);
create index events_shipment_idx on ndr.events (shipment_id, id);
create index events_conversation_idx on ndr.events (conversation_id, id);

-- Outbox of TMS writes. The unique key is what makes a write-back idempotent on our
-- side; the same key is sent to the TMS as Idempotency-Key so it is idempotent there too.
create table ndr.tms_writes (
  id              bigint generated always as identity primary key,
  tenant_id       uuid not null references ndr.tenants (id) on delete cascade,
  conversation_id uuid references ndr.conversations (id) on delete set null,
  awb             text not null,
  action          text not null,
  payload         jsonb not null,
  idempotency_key text not null,
  status          text not null default 'pending' check (status in ('pending', 'succeeded', 'rejected', 'failed')),
  attempts        int not null default 0,
  last_error      text,
  response        jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, idempotency_key)
);
create index tms_writes_awb_idx on ndr.tms_writes (tenant_id, awb);

create table ndr.llm_calls (
  id              bigint generated always as identity primary key,
  conversation_id uuid references ndr.conversations (id) on delete cascade,
  model           text not null,
  input_tokens    int not null default 0,
  output_tokens   int not null default 0,
  cost_usd        numeric not null default 0,
  latency_ms      int not null default 0,
  ok              boolean not null,
  error           text,
  created_at      timestamptz not null default now()
);
create index llm_calls_conversation_idx on ndr.llm_calls (conversation_id);

-- G2: per-brand configuration.
create table ndr.brand_config (
  brand           text primary key,
  tone            text not null default 'friendly' check (tone in ('friendly', 'formal')),
  allowed_actions text[] not null default '{reattempt,address_update,prepaid,rto,opt_out}',
  languages       text[] not null default '{en,hinglish,hi,ta}',
  support_contact text not null default 'Dellivery support, 1800-000-0000 (9 am to 9 pm)',
  updated_at      timestamptz not null default now()
);

-- Token bucket per TMS key, shared by every serverless instance.
create table ndr.rate_buckets (
  key_id     text primary key,
  tokens     double precision not null,
  updated_at timestamptz not null default now()
);

create table ndr.pincodes (
  pincode     text primary key,
  valid       boolean not null,
  serviceable boolean not null,
  checked_at  timestamptz not null default now()
);

-- Where the NDR poller got to, per tenant.
create table ndr.sync_state (
  tenant_id   uuid primary key references ndr.tenants (id) on delete cascade,
  next_page   int not null default 1,
  ndr_total   int,
  full_syncs  int not null default 0,
  last_run_at timestamptz
);

/*
 * Take one token for a TMS key. Returns 0 when a token was taken, otherwise the
 * number of milliseconds to wait before asking again. One statement, so it is atomic
 * across concurrent serverless instances. Capacity 5 with a refill of 0.4/s keeps any
 * 60-second window at or below 5 + 24 = 29 requests, under the TMS limit of 30.
 */
create or replace function ndr.take_token(p_key text, p_capacity double precision default 5, p_per_second double precision default 0.4)
returns int
language plpgsql
set search_path = ''
as $$
declare
  v_tokens double precision;
begin
  insert into ndr.rate_buckets as b (key_id, tokens, updated_at)
  values (p_key, p_capacity, clock_timestamp())
  on conflict (key_id) do update
    set tokens = least(p_capacity, b.tokens + extract(epoch from (clock_timestamp() - b.updated_at)) * p_per_second),
        updated_at = clock_timestamp()
  returning tokens into v_tokens;

  if v_tokens >= 1 then
    update ndr.rate_buckets set tokens = tokens - 1 where key_id = p_key;
    return 0;
  end if;
  return ceil((1 - v_tokens) / p_per_second * 1000)::int;
end;
$$;

# Architecture

NDR Rescue is one Next.js application on Vercel with a Postgres database on Supabase. It talks to three outside systems: the Dellivery TMS (sandbox), a GPT-4.1 mini deployment on Azure AI Foundry (for understanding customer messages), and the customer (through a web chat that stands in for WhatsApp).

## The shape of it

```mermaid
flowchart LR
  subgraph TMS["Dellivery TMS (sandbox)"]
    feed["NDR feed<br/>GET /v1/ndr"]
    hook["ndr.created webhook"]
    writes["Write endpoints<br/>reattempt, address,<br/>payment-mode, rto, opt-out"]
    pin["Pincode check"]
  end

  subgraph APP["NDR Rescue (Next.js on Vercel)"]
    tick["/api/cron/tick<br/>poll + silence timers"]
    wh["/api/tms/webhook"]
    svc["service.ts<br/>orchestrator"]
    eng["engine.ts<br/>state machine"]
    nlu["nlu/<br/>rules + LLM"]
    wb["writeback.ts<br/>idempotent outbox"]
    cli["tms/client.ts<br/>rate limit, retry, backoff"]
    evalh["/api/eval/*<br/>test hooks"]
    chatapi["/api/chat/[token]"]
    opsapi["/api/ops/*"]
  end

  subgraph DB["Postgres (Supabase), schema ndr"]
    t1[("shipments<br/>conversations<br/>messages")]
    t2[("events (timeline)<br/>tms_writes (outbox)")]
    t3[("rate_buckets<br/>pincodes, llm_calls")]
  end

  cron["Supabase pg_cron<br/>every minute"] --> tick
  feed --> tick
  hook --> wh
  tick --> svc
  wh --> svc
  evalh --> svc
  chatapi --> svc
  opsapi --> svc
  svc --> eng
  eng --> nlu
  nlu -. masked text .-> llm["GPT-4.1 mini<br/>(Azure AI Foundry)"]
  eng --> wb
  wb --> cli
  cli --> writes
  cli --> pin
  svc --> DB
  wb --> t2
  cli --> t3
  customer(("Customer<br/>web chat /c/token")) --> chatapi
  desk(("Ops desk<br/>/ops console")) --> opsapi
```

The flow the brief asks for, in the code's own names:

**NDR event** (`pollNdrFeed`, `ingestWebhook`) → **agent orchestrator** (`service.ts` + `agent/engine.ts`) → **customer channel** (`/c/[token]`, `Chat.tsx`) → **TMS write-back** (`writeback.ts`, `tms/client.ts`) → **ops console** (`/ops`).

## One customer message, step by step

```mermaid
sequenceDiagram
  participant C as Customer
  participant S as service.ts
  participant E as engine.ts
  participant N as nlu (rules / LLM)
  participant W as writeback.ts
  participant T as TMS

  C->>S: "kal shaam ko aa jao"
  S->>S: take the conversation lease (one message at a time)
  S->>E: handleMessage(state, text)
  E->>N: understand(text)
  Note over N: STOP and yes/no are decided by rules.<br/>Everything else: mask PII, ask the model for a form,<br/>fall back to rules if the model fails.
  N-->>E: {intent: reschedule, day: +1, slot: evening}
  E->>E: validate date (IST window, no Sunday)
  E-->>S: reply "To confirm: Saturday 26 Dec, evening. Reply YES"
  S-->>C: confirmation question (nothing written yet)
  C->>S: "haan"
  S->>E: handleMessage(state, "haan")
  E->>W: execute({type: reattempt, date, slot})
  W->>W: key = hash(tenant, awb, action), insert into outbox
  W->>T: POST /reattempt with Idempotency-Key
  T-->>W: 200 (or lost response, then retry with the same key)
  W-->>E: ok
  E-->>S: reply "Done. Booked for Saturday 26 Dec, evening"
  S->>S: save state, messages, timeline events, release lease
  S-->>C: done message
```

## The main pieces

| File | Job |
|---|---|
| `src/lib/agent/engine.ts` | The conversation state machine. Pure logic: no database, no network. Decides what to ask, when to confirm, what to write. |
| `src/lib/nlu/` | Turns a message into a form (`intent`, `day`, `slot`, `address`). `rules.ts` is a regex parser; `llm.ts` calls GPT-4.1 mini with strict structured output; `index.ts` picks between them. |
| `src/lib/templates.ts` | Every sentence the agent can send, in four languages. |
| `src/lib/pii.ts` | Masks names, phones, emails and all numbers before text goes to the LLM; redacts logs. |
| `src/lib/tms/client.ts` | TMS HTTP client: rate limiting, retries with backoff and jitter, pagination, typed errors. |
| `src/lib/writeback.ts` | Idempotent write-back with an outbox and read-back reconciliation. |
| `src/lib/service.ts` | The orchestrator. Gives the engine its real dependencies and persists the result. Also polling, silence timers and desk actions. |
| `src/lib/store.ts`, `opsQueries.ts` | All SQL. |
| `src/app/api/` | Route handlers: eval hooks, chat, cron tick, webhook, ops console API. |
| `src/components/` | Ops console (`Queue`, `ConversationPane`, `Numbers`, `Brands`) and customer chat (`Chat`). |

## Data model

```mermaid
erDiagram
  tenants ||--o{ shipments : has
  tenants ||--o{ conversations : has
  shipments ||--o{ conversations : "talked about in"
  conversations ||--o{ messages : contains
  shipments ||--o{ events : "timeline of"
  conversations ||--o{ tms_writes : "outbox of"
  conversations ||--o{ llm_calls : "cost of"

  tenants { uuid id PK
    text kind "primary or eval"
    text key_hash "sha256 of the TMS key"
    text key_cipher "AES-256-GCM" }
  shipments { uuid id PK
    text awb "unique per tenant"
    text reason_code
    jsonb address
    bool opted_out }
  conversations { uuid id PK
    text status "active, needs_human, resolved, closed, opted_out"
    text mode "agent or human"
    jsonb state "the engine's ConvState"
    text outcome
    timestamptz nudge_at "silence timer"
    timestamptz lock_until "lease" }
  messages { bigint id PK
    text sender "agent, customer, ops, system"
    text text }
  events { bigint id PK
    text type
    text actor
    jsonb detail }
  tms_writes { bigint id PK
    text idempotency_key "unique per tenant"
    text status "pending, succeeded, rejected, failed"
    int attempts }
```

Also: `brand_config` (tone, allowed actions, languages per brand), `rate_buckets` (one token bucket per TMS key), `pincodes` (serviceability cache), `sync_state` (poller cursor). Migrations are in `db/migrations/`.

A **tenant** is one TMS API key. Our own key is the pilot; every key passed to the eval hooks becomes its own tenant with its own rate-limit bucket, so a test run can never eat the pilot's request budget or see its data.

## How each hard requirement is met

**Never double-book a re-attempt (M2, M4).** Three layers, any one of which is enough on its own:

1. The engine writes only after the customer says yes, and a resolved conversation ignores a second yes. A yes that commits a write must come from the rule parser, or from the model with the rule parser not objecting: a message containing "no", "not" or "wait" is never a yes. (Found in testing: after "Shall we return it?", the model read "no wait, I want it" as yes.)
2. The idempotency key is a hash of (tenant, AWB, action payload, key of the previous accepted write of that kind). A retry of the same write gives the same key in any process. A later change back to an earlier value ("evening", then "morning", then "evening" again) gives a new key, because it is a new change and must reach the TMS. If the customer confirms exactly what we last wrote, the outbox (`tms_writes`) says so, and we read the shipment from the TMS to check it still shows it before skipping the call.
3. The key goes to the TMS as `Idempotency-Key`. I verified on the sandbox that the same key is applied once and a different key is applied again.

When the TMS loses the response to a write that succeeded, the client retries with the same key. If every retry fails, `writeback.ts` reads the shipment back and checks whether the change is already there before reporting failure.

**Rate limit, retries, pagination (M2).** One token bucket per TMS key, stored in Postgres (`take_token`), because serverless instances share no memory. Capacity 5 and refill 0.4 per second keeps any 60-second window at 29 requests or fewer. A 429 waits for `Retry-After`. 5xx, timeouts and network errors retry up to 5 times with exponential backoff and full jitter. A definite 4xx is never retried. The poller walks `next_page` and stores its cursor.

**Right conversation, right language, structured outcome (M3).** The opening template is chosen by failure reason. Language starts from the TMS's `preferred_language` and then follows the customer (script detection for Hindi and Tamil, the LLM or a word list for Hinglish against English). The outcome is a typed `Action`, validated before the customer is asked to confirm: dates against the IST window and the Sunday rule, pincodes against six digits and the TMS serviceability endpoint.

**One reminder, polite close, STOP (M3, M6).** `nudge_at` is the silence timer; the tick sends one reminder, then (bonus) one voice call, then hands to the desk. Abuse closes with one polite message and no write. STOP is matched by rules before anything else, calls the TMS opt-out, and the conversation never produces another message; the console refuses desk messages to it too.

**PII (M6).** Before the LLM call, `maskForLlm` replaces the customer's name, emails, phone numbers and every other number with tokens such as `[D6_3]` ("a six-digit number"). The model fills its form with tokens and the real values are swapped back locally. Dates and clock times are first converted to safe tokens (`[DATE:2026-12-26]`) so the model can still read them. Numbers the model returns are accepted only if they appear in the customer's own text. Logs carry ids and event names, never message bodies, and pass through a redactor. The console shows a masked phone number.

**No promises (M6).** The agent cannot compose text; it selects a template. The LLM's output is a form, not a sentence, so there is nothing for a prompt injection to say. Desk messages are checked by `guard.ts` before sending.

## Trade-offs I made

| Decision | Why | What it costs |
|---|---|---|
| **Templates for every reply, LLM only for understanding** | "Never promise a refund" becomes a property of the code, replies are instant and free, and it mirrors WhatsApp's template model | Replies are less conversational. An unusual question gets a generic answer or a hand-over. |
| **Rules as a fallback for the LLM, not the other way round** | The LLM handles paraphrase and mixed language far better. Rules keep the agent alive if the LLM is down, and decide STOP and yes/no, which must never depend on a model | Two parsers to maintain. The rule parser was tuned on the sample set, so its 100% there is not evidence about unseen messages. |
| **Confirm before every write** | A wrong reschedule costs a courier trip. One extra message is cheaper | One more turn per conversation; some customers drop off before confirming. |
| **Serverless (Vercel) instead of a long-running worker** | Free, no cold-server sleep, nothing to keep alive until 31 January | No in-process scheduler or memory: timers live in the database and are driven by a once-a-minute cron; the rate limiter is a table. |
| **Polling as source of truth, webhook as a hint** | The TMS engineer said the webhook drops events | Up to a minute of delay when the webhook misses. |
| **A lease column instead of a queue** | One message at a time per conversation is all the ordering this needs | A crashed request holds the lease for up to 90 seconds. |
| **Web chat instead of real WhatsApp** | A WhatsApp Business number cannot be approved in five days | Reply rates on the demo say nothing about real customers. |
| **Masking digits, not street names** | Without a house number, pincode, phone or name, a street name does not identify a household, and the model needs the words to tell a landmark from a street | Stricter legal reading may want addresses parsed without any LLM; the rule parser already does that and could be made the only path for addresses. |
| **TMS keys encrypted in the database with an app secret** | The eval hooks hand us keys we must reuse on later messages | In production this belongs in a secrets manager with rotation. |

## What I would do next

1. Consume delivery outcomes from the TMS so "rescued" can be checked against "actually delivered" (re-attempt success, the metric Ritu cares about).
2. Move the channel to the WhatsApp Business API; `service.customerMessage` is already the single entry point for an inbound message.
3. Retry failed opt-out and write-back rows from the outbox automatically, with an alert when one stays failed.
4. Per-brand template wording, reviewed by each brand.
5. Role-based access and an audit export for the desk.

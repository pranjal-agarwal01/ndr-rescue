# NDR Rescue

An AI agent for Dellivery that contacts customers on chat when a delivery fails, fixes what can be fixed in their language, and writes the result back to the TMS exactly once.

Built for the India AI Open, Round 2, Forward Deployed Engineer track (Build level).

- **Live link:** https://ndr-rescue-rouge.vercel.app
- **Discovery note (M1):** [docs/discovery.md](docs/discovery.md)
- **Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md)

## Try it in three minutes

1. Open the live link and choose **Open the ops console**.
2. Sign in with a test login:

   | Role | Email | Password |
   |---|---|---|
   | Desk lead (can change brand rules) | `ritu@dellivery.example` | `rescue-demo-2026` |
   | Desk agent | `fatima@dellivery.example` | `rescue-demo-2026` |

3. Go to **Test a chat**, pick a failure reason and a language, and press **Start test chat**. This creates a real NDR in the TMS sandbox.
4. Open the customer chat link and reply as the customer. Things to try:
   - `kal shaam ko aa jao`, then `haan` (Hinglish re-attempt)
   - `Flat 302, Shanti Apartments, near SBI ATM, pincode 40002` (bad pincode, gets rejected), then `400021`
   - `ஆன்லைனில் செலுத்தலாமா?` (Tamil, pay online)
   - `Discount do toh le lunga` (no promise is made)
   - `STOP`
5. Back in the console, open **Queue** to see the conversation, its shipment label and timeline. A strip above the chat shows what was written to the TMS (for a re-attempt, the booked date and slot), and **Sent to the TMS** lists each write with its idempotency key. Press **Take over** to write to the customer yourself, **Hand back to agent** to return it, or use **Change the delivery** to write to the TMS from the desk. **Compare with the TMS** reads the shipment live from the sandbox.
6. **Numbers** shows contacted, replied, resolved, rescued %, median time to resolve and cost per rescue. **Brand rules** changes tone, allowed actions and languages per brand.

All shipments and customers are sandbox test data. The pilot's 2,000 seeded shipments have no real customer behind them, so some of them were answered by scripted test customers (`npm run simulate`, which replays customer turns from the pilot pack through the normal pipeline). Reply and rescue rates on the live link therefore show that the system works end to end; they are not evidence about real customers.

## Test hooks for the automated tests

Enabled on the live deployment with `EVAL_HOOKS_ENABLED=true`. Paths and shapes are exactly as in the brief.

```
POST /api/eval/conversations
  {"awb": "...", "tms_api_key": "..."}
  -> {"conversation_id": "...", "messages": [{"text": "..."}]}

POST /api/eval/conversations/{id}/messages
  {"text": "..."}
  -> {"messages": [{"text": "..."}]}     (returned after any TMS write-back has finished)
```

Each `tms_api_key` gets its own tenant and its own rate-limit budget. Conversations started this way appear in the console under **Automated test runs**.

## Feature status

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Discovery note | Done | `docs/discovery.md` |
| M2 | TMS client: retries, backoff, rate limit, pagination, idempotent writes | Done | `src/lib/tms/client.ts`, `src/lib/writeback.ts`, tests in `tests/tms.test.ts` |
| M3 | Conversation agent: right opening per reason, customer's language, structured outcome, confirmation, one reminder, polite close | Done | `src/lib/agent/engine.ts`, `src/lib/nlu/`, `src/lib/templates.ts` |
| M4 | Write-back (re-attempt, address, prepaid, RTO, opt-out) and per-shipment timeline | Done | `src/lib/writeback.ts`, `events` table, console timeline |
| M5 | Ops console: live list with filters, conversation view, human takeover, metrics | Done | `/ops`, `/ops/numbers` |
| M6 | Safety: PII masked in prompts and logs, no promises, STOP opts out | Done | `src/lib/pii.ts`, `src/lib/guard.ts`, engine rules |
| G1 | Eval harness on the 300 samples, cost per rescued shipment | Done | `npm run eval`, results in `eval/` |
| G2 | Per-brand config: tone, allowed actions, languages | Done | `/ops/brands`, `brand_config` table |
| Bonus | Pincode serviceability check | Done | Checked against `GET /v1/pincodes/{pincode}` before an address is confirmed |
| Bonus | Replies in Hindi and Tamil script | Done | All templates exist in English, Hinglish, Hindi and Tamil |
| Bonus | Outbound voice call for customers who do not reply | Partly | Works in the web chat using the browser's speech synthesis and recognition (best in Chrome). It is not a real phone call: no telephony provider is connected. After an unanswered reminder the chat rings; **Call the customer** in the console, or **Ring this customer** on the test page, rings it at once; the customer presses **Answer** in the chat. |

**Known limits**

- The customer channel is a web chat, not WhatsApp. See the discovery note for why.
- "Rescued" means the TMS accepted the write. Whether the parcel was then delivered is not visible in the sandbox.
- Hindi and Tamil templates were written with AI help and have not been reviewed by a native speaker. That review is needed before real customers see them.
- Same-day slot cut-off times (10:00, 14:00, 18:00) are my assumption, to be confirmed with ops.
- A failed opt-out or write-back is shown in the timeline and handed to the desk; it is not retried automatically yet.
- The agent wants a plain yes before it writes. "Yes, Monday evening is fine" is read back once more instead of being taken as the confirmation. This is deliberate: a wrong write costs more than an extra message.
- Under a burst, replies queue behind the TMS limit of 30 requests a minute per key, so 20 conversations started together take a few minutes rather than failing.

## Eval results (G1)

`npm run eval` runs the 300 sample conversations from the pilot pack through the real engine with a fake TMS and scores the final outcome against the gold label (action, date and slot, address fields, rejected pincode, and for non-writing outcomes that nothing was written).

| Mode | Outcome accuracy | LLM cost per rescued shipment |
|---|---|---|
| Rules only (no LLM) | 300 / 300 | ₹0 |
| GPT-4.1 mini + rules fallback | 300 / 300 | About ₹0.06 (275 model calls cost $0.11 to $0.13 in total across runs; 183 shipments rescued) |

Read these with care: the rule parser was tuned on these same 300 conversations and the model's instructions were written with them in view, so both scores are in-sample. The hidden conversations are the reason the LLM is the primary path. Full results, including every failure, are in `eval/results-*.json`.

## Run it locally

Requirements: Node 20 or newer, a Postgres database (Supabase works), a TMS sandbox key.

```bash
npm install
cp .env.example .env.local      # then fill it in, see below
# apply db/migrations/*.sql to your database, in order
npm run dev                     # http://localhost:3000
```

Environment variables (`.env.example` has the full list with comments):

| Variable | What it is |
|---|---|
| `DATABASE_URL` | Postgres connection string. On Supabase use the transaction pooler (port 6543) and a role with access to schema `ndr`. |
| `TMS_BASE_URL`, `TMS_API_KEY` | The TMS sandbox and your key (`POST /v1/sandbox/tenants`). |
| `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT` | A GPT-4.1 mini deployment on Azure AI Foundry. Without these the agent runs on the rule parser alone. |
| `APP_SECRET` | Random 32 bytes. Signs console sessions and encrypts stored TMS keys. |
| `CRON_SECRET` | Shared secret for the tick endpoint and the webhook. |
| `EVAL_HOOKS_ENABLED` | `true` turns on `/api/eval/*`. |
| `OPS_USERS` | Console logins as `email:password:Name:role`, comma separated. |
| `REMINDER_AFTER_MINUTES`, `HANDOFF_AFTER_MINUTES` | Silence timers. |

Background work runs through one endpoint, called once a minute (on the live deployment by Supabase `pg_cron`):

```bash
curl -X POST http://localhost:3000/api/cron/tick -H "Authorization: Bearer $CRON_SECRET"
```

It polls the TMS NDR feed, starts conversations for new failures, sends the single reminder, and hands silent conversations to the desk. To also receive `ndr.created` webhooks, register `https://<host>/api/tms/webhook?token=$CRON_SECRET` with `POST /v1/webhooks`.

Commands:

```bash
npm test                              # 91 unit tests (no network, no database)
npm run typecheck
npm run eval -- --mode rules          # eval harness without the LLM
npm run eval                          # eval harness with the model (needs the AZURE_OPENAI_* variables)
npm run simulate -- --limit 100       # scripted customers against pilot conversations
npm run audit -- 60                   # reconcile: compare our outbox with the TMS timeline for 60 random shipments
```

## How the agent decides (short version)

1. **Understand.** A customer message becomes a small form: intent, day, slot, address parts. STOP and plain yes/no are decided by rules. Everything else goes to GPT-4.1 mini (a deployment on Azure AI Foundry) with PII masked, with a rule parser as the fallback.
2. **Decide.** A state machine validates the form (date window, Sunday rule, pincode check) and either asks for what is missing or reads the action back to the customer.
3. **Confirm.** Nothing is written until the customer says yes.
4. **Write once.** The action goes to the TMS with a deterministic idempotency key and is recorded in an outbox. A retry reuses the key; a genuine later change gets a new one.
5. **Say what happened.** The reply comes from a fixed template in the customer's language. If the write could not be confirmed, the customer is told so and the desk takes over.

More detail, diagrams and the trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md).

## AI usage log

The rules allow any AI tool and ask for an honest account, so here it is.

**Tool:** Claude Code (Anthropic), used as a coding agent in my project folder. The product itself calls GPT-4.1 mini on Azure AI Foundry at runtime for message understanding.

**How much of this is AI-written:** almost all of the code, tests and first drafts of the documents were written by Claude Code working from the contest brief, the pilot pack and my instructions. I did not hand-write the modules. My part was directing the work, making the choices listed below, reviewing the result and learning the code well enough to explain it.

**Choices I made**

- The model for understanding messages. I first picked Claude Haiku, then switched to GPT-4.1 mini on my Azure AI Foundry resource because I have credits there. The model only fills a form and sits behind one file (`src/lib/nlu/llm.ts`), so the switch did not touch the engine.
- Vercel and Supabase for hosting, so the live link stays up without a sleeping server.
- Approved fetching the pilot pack and creating a sandbox key, and creating the database project.

**Where AI helped most**

- Reading the brief and kick-off transcript and turning them into scope, rules and risks.
- Probing the TMS sandbox to learn what the thin docs do not say: that a repeated idempotency key is applied once and a new key is applied again, that an opted-out shipment rejects all writes, that sandbox-created NDRs all share one phone number (which is why opt-out is stored per shipment, not per phone).
- Writing the state machine, TMS client, SQL and console.
- Drafting the message templates in four languages.

**Where its output was checked, and how**

- 91 unit tests, written alongside the code. They caught a real bug: the PII masker was re-masking its own tokens.
- The eval harness on the 300 sample conversations.
- End-to-end runs against the live sandbox through the eval hooks, checking the TMS timeline for exactly one write.
- A live scenario run on 26 Dec: about 60 awkward conversations (changes of mind, negated answers, bad and unserviceable pincodes, refund demands, a prompt injection, STOP in four languages, duplicate and simultaneous messages, 20 conversations at once) played through the deployed eval hooks, with each shipment read back from the TMS. It found bugs the 300 clean samples could not: a return written after "no wait, I want it", a slot changed and changed back being skipped as a duplicate, and timeline details stored in a form the console could not read. All are fixed, with tests that fail on the old code. The script is not in the repo because its expected dates were fixed to that day.
- `npm run audit`: a reconciliation of our outbox against the TMS timeline. On 73 sampled shipments every accepted write appeared in the TMS exactly once.
- A design audit, an accessibility review and browser checks at 1440, 1280, 768, 390 and 320 px.
- A production hang was traced to the database pooler (pipelined queries on Supabase's transaction pooler) by reading the driver's own documentation, then fixed and documented in `src/lib/db.ts`.

**Where AI is deliberately not used in the product**

- STOP detection and yes/no confirmation: rules only, so they work when the model does not.
- Writing replies: the model never writes to a customer. Replies are fixed templates.
- Dates, pincodes and all TMS writes: validated and executed by code. The model's numbers are accepted only if they appear in the customer's own message.

## Repository map

```
src/lib/agent/engine.ts     conversation state machine
src/lib/nlu/                rules parser, LLM form-filler, schema
src/lib/templates.ts        every outbound message, four languages
src/lib/pii.ts              masking before the LLM, log redaction
src/lib/tms/client.ts       TMS client: rate limit, retry, pagination
src/lib/writeback.ts        idempotent write-back and outbox
src/lib/service.ts          orchestrator: ingest, messages, timers, desk actions
src/lib/store.ts            SQL
src/app/api/                eval hooks, chat, cron tick, webhook, console API
src/components/             ops console and customer chat
db/migrations/              Postgres schema
tests/                      unit tests
scripts/eval.ts             G1 eval harness
scripts/simulate.ts         scripted customers for the demo data
docs/discovery.md           M1 discovery note
```

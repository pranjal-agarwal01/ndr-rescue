# Discovery note: Dellivery NDR Rescue pilot

Sources: the client brief from Ritu Malhotra (Head of Last-Mile Operations), the kick-off call transcript (Ritu, Karan from the TMS team, Fatima from the NDR desk), the TMS sandbox docs, and my own probing of the sandbox on 24 December. Every number below comes from those sources unless it is marked as an assumption.

## Who this is for

| Person | What they need from the pilot |
|---|---|
| **Customer** whose cash-on-delivery parcel was not delivered | A quick message in their own language, a simple way to fix the delivery, and the right to say STOP. |
| **NDR desk agent** (Fatima's team, 40 people in Gurugram) | One screen with every conversation, the ability to jump in, and fewer hopeless calls. |
| **Ops head** (Ritu) | How many shipments were rescued, how fast, and what a rescue costs. Her ceiling is ₹10 per rescued shipment. |
| **TMS team** (Karan) | A client that respects the 30 requests a minute limit and never books the same re-attempt twice. |
| **Brand** (the D2C seller) | A lower return rate, and no promise made in its name. |

## How it works today

1. A courier marks a delivery as failed (an NDR). About 18% of COD orders fail on the first attempt.
2. The NDR desk works a spreadsheet and phones customers. They reach about 35%, often after the courier has already marked the shipment for return.
3. If the customer is reached, the agent re-books, corrects the address, or marks the return, by hand.
4. Every return to origin (RTO) costs the brand ₹150 to ₹200 in two-way freight. Brands are leaving over RTO rates.

Where it breaks: the desk is slower than the courier's return decision, phone calls go unanswered, and one language (the agent's) meets four (the customers').

## What I learned that shaped the build

- **The webhook drops events** (Karan). So polling the NDR feed is the source of truth and the webhook is only a speed-up.
- **A retried reschedule once put a parcel on a courier's run twice** (Karan). So every write carries an idempotency key, and the customer must confirm before anything is written.
- **Half of north India replies in Hinglish, Tamil Nadu in Tamil, older customers in Hindi script** (Fatima). So the agent opens in the customer's preferred language and then follows whatever they write.
- **A desk agent once offered 10% off and the brand billed Dellivery** (Ritu). So the agent cannot write free text to a customer at all. It picks from approved templates, and messages typed by desk staff are checked for promises too.
- **"Don't fight"** on refusals, and **"one reminder, we don't spam"** (Ritu). Both are hard rules in the conversation engine.
- **Legal: no phone numbers or addresses in third-party AI logs.** The LLM sees a masked message; names, phone numbers, house numbers and pincodes are replaced with tokens before the call.
- From the sandbox: a write with the same idempotency key is applied once, with a different key it is applied again. Re-attempt dates are today to three days ahead in IST, never Sunday. An opted-out shipment rejects every further write.

## Success metrics

| Metric | Baseline | Target in 4 weeks | How it is measured |
|---|---|---|---|
| RTO rate on pilot brands | 31% | below 24% | TMS shipment status, pilot brands against the same brands' previous 4 weeks |
| Re-attempt success | not given | above 70% | Re-attempts booked by the agent that end in a delivery (needs the delivery event from the TMS, see risks) |
| Median time to resolve | not given | under 2 hours | Console: first message to confirmed outcome |
| Customers contacted within 30 minutes of the failed attempt | about 35% reached at all | every NDR | Console: conversation start minus attempt time |
| Cost per rescued shipment | not given | under ₹10 | Console: LLM cost plus message fees, divided by rescued shipments |

Leading indicators the console shows from day one: contacted, replied, resolved, rescued %, waiting for a person, opt-outs.

## Scope for the 5 days

**In scope**

- NDR intake from the TMS by polling, with the webhook as a faster path.
- A conversation agent for the five failure reasons, in English, Hinglish, Hindi and Tamil.
- Four outcomes written back to the TMS: re-attempt scheduled, address updated (after a pincode check), switched to prepaid, RTO confirmed. Plus opt-out.
- One reminder for silent customers, then hand-over to the desk.
- An ops console: live list with filters, conversation view, human takeover, per-shipment timeline, metrics.
- A WhatsApp-style web chat as the customer channel.
- An eval harness on the 300 sample conversations and a cost-per-rescue figure.

**Not in scope, on purpose**

- **A real WhatsApp Business number.** Template approval and number verification take longer than the placement. The web chat has the same shape (template-first messages, one thread per customer), so the channel can be swapped without touching the agent.
- **Changing the TMS** or anything on the courier's app.
- **Refunds, discounts, compensation.** The agent declines and offers re-attempt or return.
- **Real phone calls.** The voice fallback runs in the browser as a demonstration of the flow, not over a telephone network.
- **Languages beyond the four**, and voice notes or images from customers.
- **Predicting which customers will refuse again.** Worth doing later with real outcome data.

## Risks

| Risk | What happens | What I did about it |
|---|---|---|
| A re-attempt is booked twice | The courier is penalised | Confirm before writing, one deterministic idempotency key per action, an outbox with a unique key, and a read-back when the TMS loses a response |
| The agent misunderstands and books the wrong slot | A wasted attempt and an angry customer | Every write is read back to the customer and needs a yes; the timeline shows what the customer said and what was written |
| The TMS is down or rate limited | Customers wait for an answer | Retries with backoff, a shared rate limiter, and an honest "not confirmed yet" message with hand-over if a write cannot be completed |
| The LLM is slow, down or out of credit | The agent goes silent | A rule-based parser takes over automatically; STOP and yes/no never touch the LLM |
| PII reaches a third-party model | Legal exposure | Masking before every LLM call, redacted logs, masked phone numbers in the console |
| The customer is messaged after STOP | Legal exposure | Opt-out is checked before any other rule, stored per shipment, and blocks desk messages too |
| "Rescued" looks better than it is | Finance trusts a number that does not hold | Rescued means the TMS accepted the write. Delivered-after-rescue needs the TMS delivery event, which the sandbox does not send; this is the first thing to wire up with Karan in a real rollout |
| Sandbox customers are scripted | Reply rates on the demo are not evidence | The live numbers are labelled as test data. Real reply rates come from week 1 |

## Open questions for Ritu and Karan

1. Until what hour can a slot still be booked for the same day? I assumed 10:00, 14:00 and 18:00.
2. Does an address correction also need a re-attempt booking, or does the courier retry on the next run by default? I write only what the customer confirmed.
3. What should a customer see when a pincode is not serviceable: return, or pickup from a hub?
4. Who on the desk owns the "needs a person" queue outside working hours?

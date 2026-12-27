# Discovery note: Dellivery NDR Rescue pilot

Sources: Ritu Malhotra's client brief, the kick-off call (Ritu, Karan from the TMS team, Fatima from the NDR desk), the TMS sandbox docs and my own probing of the sandbox. Numbers come from those sources unless marked as an assumption.

## Who this is for

| Person | What they need from the pilot |
|---|---|
| **Customer** whose COD parcel was not delivered | A quick message in their language, a simple fix, and the right to say STOP. |
| **NDR desk agent** (Fatima's team of 40) | One screen with every conversation, and the ability to jump in. |
| **Ops head** (Ritu) | Shipments rescued, how fast, and the cost. Her ceiling is ₹10 per rescue. |
| **TMS team** (Karan) | A client that respects 30 requests a minute and never books a re-attempt twice. |
| **Brand** (the D2C seller) | A lower return rate, and no promise made in its name. |

## How it works today

1. A courier marks a delivery as failed (an NDR). About 18% of COD orders fail on the first attempt.
2. The NDR desk works a spreadsheet and phones customers. They reach about 35%, often after the courier has already marked the shipment for return.
3. If the customer is reached, the agent re-books, corrects the address, or marks the return, by hand.
4. Every return to origin (RTO) costs the brand ₹150 to ₹200 in two-way freight. Brands are leaving over RTO rates.

Where it breaks: the desk is slower than the courier's return decision, calls go unanswered, and one language meets four.

## What I learned that shaped the build

- **The webhook drops events** (Karan). So polling is the source of truth and the webhook is a speed-up.
- **A retried reschedule once booked a parcel twice** (Karan). So every write carries an idempotency key, and the customer confirms before anything is written.
- **Customers reply in Hinglish, Tamil and Hindi script** (Fatima). So the agent opens in the preferred language and then follows what the customer writes.
- **A desk agent once offered 10% off and the brand billed Dellivery** (Ritu). So the agent writes no free text: it picks approved templates, and desk messages are checked for promises too.
- **"Don't fight"** on refusals, and **"one reminder, we don't spam"** (Ritu). Both are hard rules in the conversation engine.
- **Legal: no phone numbers or addresses in third-party AI logs.** Names, phones, house numbers and pincodes are replaced with tokens before the LLM call.
- From the sandbox: the same idempotency key is applied once, a different key again. Re-attempt dates run from today to three days ahead (IST), never Sunday. An opted-out shipment rejects every further write.

## Success metrics

| Metric | Baseline | Target in 4 weeks | How it is measured |
|---|---|---|---|
| RTO rate on pilot brands | 31% | below 24% | TMS status, against the same brands' previous 4 weeks |
| Re-attempt success | not given | above 70% | Agent-booked re-attempts that end in a delivery (needs the TMS delivery event, see risks) |
| Median time to resolve | not given | under 2 hours | Console: first message to confirmed outcome |
| Contacted within 30 minutes of the failed attempt | about 35% reached at all | every NDR | Console: conversation start minus attempt time |
| Cost per rescued shipment | not given | under ₹10 | Console: LLM cost plus message fees, per rescue |

Leading indicators the console shows from day one: contacted, replied, resolved, rescued %, waiting for a person, opt-outs.

## Scope for the 5 days

**In scope**

- NDR intake by polling, with the webhook as a faster path.
- A conversation agent for the five failure reasons, in English, Hinglish, Hindi and Tamil, on a WhatsApp-style web chat.
- Outcomes written back to the TMS: re-attempt scheduled, address updated (after a pincode check), switched to prepaid, RTO confirmed, opt-out.
- One reminder for silent customers, then hand-over to the desk.
- An ops console: live list with filters, conversation view, human takeover, per-shipment timeline, metrics.
- An eval harness on the 300 sample conversations and a cost-per-rescue figure.

**Not in scope, on purpose**

- **A real WhatsApp Business number.** Template approval takes longer than the placement. The web chat has the same shape, so the channel can be swapped without touching the agent.
- **Changing the TMS** or anything on the courier's app.
- **Refunds, discounts, compensation.** The agent declines and offers re-attempt or return.
- **Real phone calls.** The voice fallback runs in the browser, not over a telephone network.
- **Languages beyond the four**, and voice notes or images from customers.

## Risks

| Risk | What happens | What I did about it |
|---|---|---|
| A re-attempt is booked twice | The courier is penalised | Confirm before writing, a deterministic idempotency key, an outbox, and a read-back when the TMS loses a response |
| The agent misunderstands and books the wrong slot | A wasted attempt, an angry customer | Every write is read back and needs a plain yes; the timeline shows what was said and what was written |
| The TMS is down or rate limited | Customers wait | Retries with backoff, a shared rate limiter, and an honest "not confirmed yet" with hand-over |
| The LLM is slow or down | The agent goes silent | A rule-based parser takes over; STOP and yes/no never touch the LLM |
| PII reaches a third-party model | Legal exposure | Masking before every LLM call, redacted logs, masked phone numbers in the console |
| The customer is messaged after STOP | Legal exposure | Opt-out is checked first, stored per shipment, and blocks desk messages too |
| "Rescued" looks better than it is | Finance trusts a number that does not hold | Rescued means the TMS accepted the write. Delivered-after-rescue needs the TMS delivery event, which the sandbox does not send: the first thing to wire up with Karan |

## Open questions for Ritu and Karan

1. Until what hour can a same-day slot be booked? I assumed 10:00, 14:00 and 18:00.
2. Does an address correction also need a re-attempt booking, or does the courier retry by default?
3. Who owns the "needs a person" queue outside working hours?

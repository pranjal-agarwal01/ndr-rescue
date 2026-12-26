"use client";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, clock, dayLabel, usePoll } from "@/lib/client";
import { EVENTS, HANDOFF_REASONS, LANGUAGES, REASONS, STATUSES, attemptLabel, describeWrite, outcomeLabel, type WritePayload } from "@/lib/labels";

interface Detail {
  conversation: {
    id: string; awb: string; status: string; mode: string; language: string; outcome: string | null; handoff_reason: string | null;
    source: string; assigned_to: string | null; chat_token: string; started_at: string; brand: string; reason_code: string;
    courier_remark: string; attempt_no: number | null; attempted_at: string | null; payment_mode: string | null; cod_amount: string | null;
    customer_name: string; customer_phone_masked: string; address: { line1: string; landmark?: string; city?: string; pincode: string };
    items: { name: string; qty: number }[]; tms_status: string | null; opted_out: boolean;
  };
  messages: { id: string; sender: string; text: string; channel: string; created_at: string }[];
  events: { id: string; type: string; actor: string; detail: Record<string, unknown>; created_at: string }[];
  // The outbox rows for this conversation: exactly what was sent to the TMS, and whether it landed.
  writes: { id: string; action: string; payload: WritePayload; status: string; attempts: number; last_error: string | null; idempotency_key: string; updated_at: string }[];
}

type Show = "list" | "conv" | "side";
const SENDERS: Record<string, string> = { agent: "Agent", ops: "Desk", customer: "Customer", system: "System" };
const WRITE_STATUS: Record<string, string> = { succeeded: "Written to the TMS", pending: "Being written to the TMS", rejected: "Rejected by the TMS", failed: "Not written to the TMS" };

/** A barcode-like strip drawn from the AWB, so every label looks like its own parcel. */
function barcode(awb: string): string {
  let x = 0;
  const stops: string[] = [];
  for (const ch of awb + awb) {
    const w = 1 + (ch.charCodeAt(0) % 4);
    stops.push(`var(--ink) ${x}px ${x + w}px`, `transparent ${x + w}px ${x + w + 2}px`);
    x += w + 2;
  }
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

function eventLine(e: Detail["events"][number]): { text: string; note: string; tone: string } {
  const d = e.detail ?? {};
  let note = "";
  let tone = "";
  if (e.type === "tms_write") {
    const p = (d.payload ?? {}) as Record<string, string>;
    const what = p.type === "reattempt" ? `re-attempt ${p.date} ${p.slot}` : p.type === "address_update" ? `address, pincode ${p.pincode}` : String(p.type ?? d.action).replace("_", " ");
    note = d.ok ? `${what}${d.deduped ? " (already written, not sent twice)" : ""}` : `${what} failed: ${d.code}`;
    tone = d.ok ? "" : "fail";
  } else if (e.type === "understood") note = `${d.intent}, by ${d.source === "llm" ? "the model" : "rules"}`;
  else if (e.type === "handoff") { note = HANDOFF_REASONS[String(d.reason)] ?? String(d.reason ?? ""); tone = "human"; }
  else if (e.type === "pincode_rejected") note = `${d.pincode} (${String(d.reason).replace("_", " ")})`;
  else if (e.type === "resolved") note = outcomeLabel(String(d.outcome ?? ""));
  else if (e.type === "ndr_received") note = `${REASONS[String(d.reason_code)] ?? d.reason_code}: ${d.courier_remark ?? ""}`;
  else if (d.by) note = `by ${d.by}`;
  if (e.type.startsWith("human") || e.type.startsWith("ops") || e.type.includes("by_ops") || e.type === "handed_back_to_agent") tone = "human";
  return { text: EVENTS[e.type] ?? e.type.replaceAll("_", " "), note, tone };
}

export function ConversationPane({ id, onChanged, show, setShow }: { id: string; onChanged: () => void; show: Show; setShow: (s: Show) => void }) {
  const { data, error, refresh } = usePoll<Detail>(`/api/ops/conversations/${id}`, 3000);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [draft, setDraft] = useState("");
  const [action, setAction] = useState("reattempt");
  const [tms, setTms] = useState<string | null>(null);
  const threadEnd = useRef<HTMLDivElement>(null);
  const count = data?.messages.length ?? 0;

  useEffect(() => { threadEnd.current?.scrollIntoView({ block: "end" }); }, [count]);

  async function run(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setProblem("");
    try {
      await api(`/api/ops/conversations/${id}`, { body });
      await refresh();
      onChanged();
      return true;
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "That did not work.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function send(event: FormEvent) {
    event.preventDefault();
    if (draft.trim() && (await run({ op: "message", text: draft }))) setDraft("");
  }

  async function applyAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    await run({ op: "action", action: { ...f, type: action } });
  }

  async function loadTms() {
    setTms("Loading from the TMS…");
    try {
      const r = await api<{ tms: { status: string; next_attempt: { date: string; slot: string } | null; timeline?: { at: string; event: string; detail: string }[] } | null }>(`/api/ops/conversations/${id}?tms=1`);
      setTms(r.tms ? [`Status ${r.tms.status}`, `Next attempt ${r.tms.next_attempt ? `${r.tms.next_attempt.date} ${r.tms.next_attempt.slot}` : "none booked"}`, ...(r.tms.timeline ?? []).map((t) => `${clock(t.at)} ${t.event} ${t.detail}`)].join("\n") : "Not found in the TMS.");
    } catch (e) {
      setTms(e instanceof Error ? e.message : "The TMS did not answer.");
    }
  }

  if (error) return <section className="pane pane-conv"><p className="empty error" role="alert">{error}</p></section>;
  if (!data) return <section className="pane pane-conv"><p className="empty">Loading conversation…</p></section>;

  const c = data.conversation;
  const human = c.mode === "human";
  const stamp = c.status === "resolved" ? (c.outcome?.includes("rto") ? "rto" : "ok") : "wait";
  // The latest re-attempt the TMS accepted, for the label's "Next attempt" line.
  const booked = data.writes.findLast((w) => w.action === "reattempt" && w.status === "succeeded");

  return (
    <>
      <section className="pane pane-conv" aria-label="Conversation">
        <div className="conv">
          <div className="conv-head">
            <div>
              <button className="btn btn-quiet pane-switch" onClick={() => setShow("list")}>Back to list</button>
              <h2>{c.customer_name}</h2>
              <p className="small muted">
                {LANGUAGES[c.language] ?? c.language}, {human ? `handled by ${c.assigned_to ?? "the desk"}` : STATUSES[c.status]}
                {c.status === "needs_human" && c.handoff_reason ? `: ${HANDOFF_REASONS[c.handoff_reason] ?? c.handoff_reason}` : ""}
              </p>
            </div>
            <div className="conv-actions">
              <button className="btn btn-quiet pane-switch" onClick={() => setShow(show === "side" ? "conv" : "side")}>Shipment and timeline</button>
              <button className="btn" disabled={busy || c.status === "opted_out"} onClick={() => run({ op: "call" })} title="Rings the customer's chat. They answer there and speak or type.">Call the customer</button>
              {human ? (
                <button className="btn" disabled={busy} onClick={() => run({ op: "release" })}>Hand back to agent</button>
              ) : (
                <button className="btn btn-tape" disabled={busy || c.status === "opted_out"} onClick={() => run({ op: "takeover" })}>Take over</button>
              )}
            </div>
          </div>
          {data.writes.length ? (
            <ul className="written" aria-label="Changes written to the TMS">
              {data.writes.map((w) => (
                <li key={w.id} className={w.status === "succeeded" ? "ok" : w.status === "pending" ? "" : "fail"}>
                  <strong>{WRITE_STATUS[w.status] ?? w.status}</strong>
                  <span>{describeWrite(w.payload)}{w.status === "succeeded" || w.status === "pending" ? "" : `: ${w.last_error ?? "no reason given"}`}</span>
                  <time dateTime={w.updated_at} className="small muted num">{clock(w.updated_at)}</time>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="pane-body">
            <div className="thread" aria-live="polite">
              {data.messages.map((m) => (
                <div key={m.id} className={`bubble ${m.sender}`}>
                  {m.text}
                  <span className="by">{SENDERS[m.sender] ?? m.sender}{m.channel === "voice" ? ", voice call" : ""}, {clock(m.created_at)}</span>
                </div>
              ))}
              <div ref={threadEnd} />
            </div>
          </div>
          {human ? (
            <form className="composer" onSubmit={send}>
              <label>
                <span className="sr-only">Message to customer</span>
                <input className="input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={`Write to ${c.customer_name}…`} maxLength={2000} autoComplete="off" name="message" />
              </label>
              <button className="btn btn-primary" disabled={busy || !draft.trim()}>Send</button>
              {problem ? <p className="error small full" role="alert">{problem}</p> : null}
            </form>
          ) : (
            <p className="composer note small muted">
              {c.status === "opted_out" ? "This customer opted out and must not be messaged." : "The agent is handling this chat. Take over to write to the customer yourself."}
            </p>
          )}
        </div>
      </section>

      <aside className="pane pane-side" aria-label="Shipment">
        <div className="pane-body">
          <button className="btn btn-quiet pane-switch back-to-chat" onClick={() => setShow("conv")}>Back to chat</button>
          <div className="label">
            <div className="label-top">
              <div>
                <div className="small muted">AWB</div>
                <div className="label-awb num" translate="no">{c.awb}</div>
              </div>
              <div className="small label-side">{c.brand}<br />Attempt {c.attempt_no ?? "?"}</div>
            </div>
            <div className="barcode" style={{ backgroundImage: barcode(c.awb) }} role="presentation" />
            <dl className="label-grid">
              <dt>To</dt><dd>{c.customer_name}, <span className="num">{c.customer_phone_masked}</span></dd>
              <dt>Address</dt><dd>{[c.address.line1, c.address.landmark ? `near ${c.address.landmark}` : null, c.address.city].filter(Boolean).join(", ")} <span className="num">{c.address.pincode}</span></dd>
              <dt>Parcel</dt><dd>{c.items.map((i) => `${i.name} x${i.qty}`).join(", ")}, <span className="num">₹{Number(c.cod_amount ?? 0)}</span> {c.payment_mode}</dd>
              <dt>Failed</dt><dd>{REASONS[c.reason_code] ?? c.reason_code}. {c.courier_remark}{c.attempted_at ? `, ${dayLabel(c.attempted_at)} ${clock(c.attempted_at)}` : ""}</dd>
              {booked ? <><dt>Next attempt</dt><dd><strong>{attemptLabel(booked.payload)}</strong></dd></> : null}
            </dl>
            <div className="label-tear">
              <span className={`stamp ${stamp}`}>{c.status === "resolved" ? outcomeLabel(c.outcome) : STATUSES[c.status]}</span>
              <a className="small" href={`/c/${c.chat_token}`} target="_blank" rel="noreferrer">Open customer chat</a>
            </div>
          </div>

          <div className="side-section">
            <h3>Change the delivery</h3>
            <form className="actions-form" onSubmit={applyAction}>
              <label className="field">
                <span>Action</span>
                <select className="input" value={action} onChange={(e) => setAction(e.target.value)}>
                  <option value="reattempt">Book a re-attempt</option>
                  <option value="address_update">Update the address</option>
                  <option value="prepaid">Switch to prepaid</option>
                  <option value="rto">Confirm return (RTO)</option>
                  <option value="opt_out">Opt the customer out</option>
                </select>
              </label>
              {action === "reattempt" ? (
                <div className="two">
                  <label className="field"><span>Date</span><input className="input" type="date" name="date" required /></label>
                  <label className="field"><span>Slot</span>
                    <select className="input" name="slot"><option value="morning">Morning</option><option value="afternoon">Afternoon</option><option value="evening">Evening</option></select>
                  </label>
                </div>
              ) : null}
              {action === "address_update" ? (
                <>
                  <label className="field"><span>House, street, area</span><input className="input" name="line1" required autoComplete="off" defaultValue={c.address.line1} /></label>
                  <div className="two">
                    <label className="field"><span>Landmark</span><input className="input" name="landmark" autoComplete="off" defaultValue={c.address.landmark ?? ""} /></label>
                    <label className="field"><span>Pincode</span><input className="input num" name="pincode" required autoComplete="off" inputMode="numeric" pattern="[0-9]{6}" defaultValue={c.address.pincode} /></label>
                  </div>
                </>
              ) : null}
              {action === "rto" ? <label className="field"><span>Reason</span><input className="input" name="reason" autoComplete="off" defaultValue="Customer does not want the order" /></label> : null}
              {action === "rto" || action === "opt_out" ? (
                // These two cannot be undone in the TMS, so the desk has to tick a box first.
                <label className="checks"><input type="checkbox" required /> I understand this cannot be undone</label>
              ) : null}
              <button className="btn btn-primary" disabled={busy}>Write to TMS</button>
              {problem && !human ? <p className="error small" role="alert">{problem}</p> : null}
              <p className="small muted">Uses the same idempotent write-back as the agent, so a repeated click cannot double-book.</p>
            </form>
            <div className="conv-actions">
              <button className="btn btn-quiet" disabled={busy} onClick={() => run({ op: "close", note: "Closed from the console" })}>Close without a change</button>
            </div>
          </div>

          {data.writes.length ? (
            <div className="side-section">
              <h3>Sent to the TMS</h3>
              <ol className="timeline">
                {data.writes.map((w) => (
                  <li key={w.id} className={w.status === "succeeded" || w.status === "pending" ? "" : "fail"}>
                    <time dateTime={w.updated_at} className="num">{clock(w.updated_at)}</time>
                    <div>
                      <span className="what">{describeWrite(w.payload)}</span>
                      <div className="muted">{WRITE_STATUS[w.status] ?? w.status}{w.attempts > 1 ? ` after ${w.attempts} tries` : ""}{w.last_error && w.status !== "succeeded" ? `: ${w.last_error}` : ""}</div>
                      <div className="muted num" translate="no" title="The same key is sent on every retry, so the TMS applies this change once.">Key {w.idempotency_key.slice(0, 16)}…</div>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}

          <div className="side-section">
            <h3>Timeline</h3>
            <ol className="timeline">
              {data.events.filter((e) => e.type !== "write_ok" && e.type !== "write_failed").map((e) => {
                const line = eventLine(e);
                return (
                  <li key={e.id} className={line.tone}>
                    <time dateTime={e.created_at} className="num">{clock(e.created_at)}</time>
                    <div><span className="what">{line.text}</span>{line.note ? <div className="muted">{line.note}</div> : null}</div>
                  </li>
                );
              })}
            </ol>
            <button className="btn btn-quiet" onClick={loadTms}>Compare with the TMS</button>
            {tms ? <pre className="tms-dump">{tms}</pre> : null}
          </div>
        </div>
      </aside>
    </>
  );
}

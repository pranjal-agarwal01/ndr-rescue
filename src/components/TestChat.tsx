"use client";
// Start a test conversation: creates a fresh NDR in the TMS sandbox and opens the customer chat.
import { useState, type FormEvent } from "react";
import { api } from "@/lib/client";
import { REASONS } from "@/lib/labels";

interface Started { conversation_id: string; chat_token: string; awb: string; ringing?: boolean }

export function TestChat() {
  const [started, setStarted] = useState<Started[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function start(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const s = await api<Started>("/api/ops/test", { body: { reason_code: f.get("reason"), language: f.get("language"), customer_name: f.get("name") } });
      setStarted((list) => [s, ...list]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start the test.");
    } finally {
      setBusy(false);
    }
  }

  /** Bonus: ring the customer's chat now, instead of waiting for an unanswered reminder. */
  async function ring(id: string) {
    setError("");
    try {
      await api(`/api/ops/conversations/${id}`, { body: { op: "call" } });
      setStarted((list) => list.map((s) => (s.conversation_id === id ? { ...s, ringing: true } : s)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not place the call.");
    }
  }

  return (
    <main id="main" className="page">
      <div className="inner narrow">
        <div>
          <h1>Test a chat as the customer</h1>
          <p className="muted">This creates a new failed delivery in the TMS sandbox, sends the agent’s first message, and gives you the customer’s chat link. Reply in English, Hinglish, Hindi or Tamil.</p>
        </div>
        <form className="panel" onSubmit={start}>
          <label className="field"><span>Why the delivery failed</span>
            <select className="input" name="reason">{Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          </label>
          <div className="two">
            <label className="field"><span>Customer’s preferred language</span>
              <select className="input" name="language"><option value="en">English</option><option value="hi">Hindi</option><option value="ta">Tamil</option></select>
            </label>
            <label className="field"><span>Customer name</span><input className="input" name="name" autoComplete="off" defaultValue="Asha Verma" maxLength={40} /></label>
          </div>
          <button className="btn btn-primary" disabled={busy}>{busy ? "Creating the failed delivery…" : "Start test chat"}</button>
          {error ? <p className="error" role="alert">{error}</p> : null}
        </form>
        {started.map((s) => (
          <div key={s.conversation_id} className="notice">
            <p>Started <span className="num">{s.awb}</span>. <a href={`/c/${s.chat_token}`} target="_blank" rel="noreferrer">Open the customer chat</a>, then watch it in the <a href="/ops">queue</a>.</p>
            <p className="small">
              <button className="btn" onClick={() => ring(s.conversation_id)} disabled={s.ringing}>{s.ringing ? "Ringing the customer’s chat" : "Ring this customer (voice call)"}</button>{" "}
              {s.ringing ? "Go to the customer chat and press Answer. In Chrome you can speak; in other browsers, type and the agent reads its reply aloud." : "The agent calls customers who ignore its reminder. This rings the chat now so you can try it."}
            </p>
          </div>
        ))}
      </div>
    </main>
  );
}

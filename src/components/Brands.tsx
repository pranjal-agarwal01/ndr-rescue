"use client";
// G2: per-brand rules. Tone, which actions the agent may offer, and which languages it may use.
import { useState, type FormEvent } from "react";
import { api, usePoll } from "@/lib/client";
import { LANGUAGES } from "@/lib/labels";

interface Brand { brand: string; tone: string; allowed_actions: string[]; languages: string[]; support_contact: string }
const ACTIONS: Record<string, string> = { reattempt: "Book re-attempts", address_update: "Correct addresses", prepaid: "Switch to prepaid", rto: "Confirm returns" };

function BrandForm({ b, onSaved }: { b: Brand; onSaved: () => void }) {
  const [state, setState] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    setState("Saving");
    try {
      await api("/api/ops/brands", { method: "PUT", body: { brand: b.brand, tone: f.get("tone"), allowed_actions: f.getAll("action"), languages: f.getAll("language"), support_contact: f.get("support") } });
      setState("Saved");
      onSaved();
    } catch (e) {
      setState(e instanceof Error ? e.message : "Could not save");
    }
  }
  return (
    <form className="panel" onSubmit={save}>
      <h2>{b.brand}</h2>
      <div className="two">
        <label className="field"><span>Tone</span>
          <select className="input" name="tone" defaultValue={b.tone}><option value="friendly">Friendly (Hi Asha!)</option><option value="formal">Formal (Dear Asha,)</option></select>
        </label>
        <label className="field"><span>Support contact shown to customers</span><input className="input" name="support" defaultValue={b.support_contact} maxLength={120} /></label>
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 600, marginBottom: 4 }}>The agent may</legend>
        <div className="checks">
          {Object.entries(ACTIONS).map(([k, v]) => <label key={k}><input type="checkbox" name="action" value={k} defaultChecked={b.allowed_actions.includes(k)} />{v}</label>)}
        </div>
      </fieldset>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="small" style={{ fontWeight: 600, marginBottom: 4 }}>Languages</legend>
        <div className="checks">
          {Object.entries(LANGUAGES).map(([k, v]) => <label key={k}><input type="checkbox" name="language" value={k} defaultChecked={b.languages.includes(k)} disabled={k === "en"} />{v}</label>)}
        </div>
      </fieldset>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button className="btn btn-primary">Save rules</button>
        <span className="small" role="status">{state}</span>
      </div>
    </form>
  );
}

export function Brands() {
  const { data, error, refresh } = usePoll<{ brands: Brand[] }>("/api/ops/brands", 60000);
  return (
    <main className="page">
      <div className="inner">
        <div>
          <h1>Brand rules</h1>
          <p className="muted" style={{ maxWidth: "70ch" }}>Each brand decides how the agent sounds and what it may offer. English is always on as the fallback, and customers can always opt out. An action that is switched off is handed to the desk instead.</p>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        {data && data.brands.length === 0 ? <p className="muted">Brands appear here once their shipments arrive from the TMS.</p> : null}
        {data?.brands.map((b) => <BrandForm key={b.brand} b={b} onSaved={refresh} />)}
      </div>
    </main>
  );
}

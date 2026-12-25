"use client";
// M5 metrics: contacted, resolved, rescued %, time to resolve, plus the cost of a rescue.
import { useState } from "react";
import { usePoll } from "@/lib/client";
import { LANGUAGES, REASONS } from "@/lib/labels";

interface Group { key: string; contacted: number; replied: number; rescued: number }
interface Metrics {
  totals: {
    contacted: number; replied: number; resolved: number; rescued: number; rto_confirmed: number; needs_human: number;
    opted_out: number; active: number; no_reply: number; median_resolve_seconds: number | null; within_30_min: number;
  };
  byReason: Group[];
  byLanguage: Group[];
  cost: { llmCalls: number; llmInr: number; templateMessages: number; messagingInr: number; totalInr: number; perRescuedInr: number | null; usdInr: number; whatsappInrPerTemplate: number };
}

const pct = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)}%` : "0%");
const rupees = (n: number) => `₹${n < 10 ? n.toFixed(2) : Math.round(n).toLocaleString("en-IN")}`;

function duration(seconds: number | null): string {
  if (seconds == null) return "No data yet";
  if (seconds < 90) return `${seconds} sec`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(1)} h`;
}

function Breakdown({ title, groups, names }: { title: string; groups: Group[]; names: Record<string, string> }) {
  return (
    <section className="panel" style={{ padding: 0, overflowX: "auto" }}>
      <table className="table">
        <caption className="sr-only">{title}</caption>
        <thead>
          <tr><th scope="col">{title}</th><th scope="col" className="n">Contacted</th><th scope="col" className="n">Replied</th><th scope="col" className="n">Rescued</th><th scope="col">Rescued of those who replied</th></tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.key}>
              <th scope="row" style={{ color: "var(--ink)", fontSize: 15 }}>{names[g.key] ?? g.key}</th>
              <td className="n num">{g.contacted.toLocaleString("en-IN")}</td>
              <td className="n num">{g.replied.toLocaleString("en-IN")}</td>
              <td className="n num">{g.rescued.toLocaleString("en-IN")}</td>
              <td>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 44px", gap: 8, alignItems: "center" }} title={`${g.rescued} rescued of ${g.replied} who replied`}>
                  <div className="bar"><i style={{ width: pct(g.rescued, g.replied) }} /></div>
                  <span className="num small">{pct(g.rescued, g.replied)}</span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function Numbers() {
  const [scope, setScope] = useState("pilot");
  const { data, error } = usePoll<Metrics>(`/api/ops/metrics?scope=${scope}`, 15000);

  return (
    <main className="page">
      <div className="inner">
        <div className="conv-head" style={{ padding: 0, border: 0 }}>
          <h1>How the pilot is doing</h1>
          <label>
            <span className="sr-only">Which conversations</span>
            <select className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="pilot">Pilot shipments</option>
              <option value="eval">Automated test runs</option>
              <option value="all">Everything</option>
            </select>
          </label>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        {!data && !error ? <p className="muted">Loading numbers</p> : null}
        {data ? (
          <>
            <section className="figures" aria-label="Headline numbers">
              <div className="figure"><div className="value hero num">{pct(data.totals.rescued, data.totals.contacted)}</div><div className="label-text">Rescued</div><div className="small muted">{data.totals.rescued.toLocaleString("en-IN")} of {data.totals.contacted.toLocaleString("en-IN")} contacted</div></div>
              <div className="figure"><div className="value num">{data.totals.contacted.toLocaleString("en-IN")}</div><div className="label-text">Contacted</div><div className="small muted">{pct(data.totals.within_30_min, data.totals.contacted)} within 30 min of the failed attempt</div></div>
              <div className="figure"><div className="value num">{data.totals.replied.toLocaleString("en-IN")}</div><div className="label-text">Replied</div><div className="small muted">{pct(data.totals.replied, data.totals.contacted)} of contacted</div></div>
              <div className="figure"><div className="value num">{data.totals.resolved.toLocaleString("en-IN")}</div><div className="label-text">Resolved</div><div className="small muted">{data.totals.rto_confirmed.toLocaleString("en-IN")} of them confirmed returns</div></div>
              <div className="figure"><div className="value num">{duration(data.totals.median_resolve_seconds)}</div><div className="label-text">Median time to resolve</div><div className="small muted">Target: under 2 hours</div></div>
              <div className="figure"><div className="value num">{data.totals.needs_human.toLocaleString("en-IN")}</div><div className="label-text">Waiting for a person</div><div className="small muted">{data.totals.no_reply.toLocaleString("en-IN")} had no reply after a reminder</div></div>
            </section>

            <section className="panel">
              <h2>What a rescue costs</h2>
              <p className="num" style={{ fontSize: 22, fontWeight: 650 }}>
                {data.cost.perRescuedInr == null ? "No rescues yet" : `${rupees(data.cost.perRescuedInr)} per rescued shipment`}
              </p>
              <p className="small muted" style={{ maxWidth: "75ch" }}>
                Total {rupees(data.cost.totalInr)}: {rupees(data.cost.llmInr)} for {data.cost.llmCalls.toLocaleString("en-IN")} Claude Haiku calls (at ₹{data.cost.usdInr} to the dollar)
                and {rupees(data.cost.messagingInr)} for {data.cost.templateMessages.toLocaleString("en-IN")} opening and reminder messages, priced at an assumed
                ₹{data.cost.whatsappInrPerTemplate} per WhatsApp template. Replies inside an open chat are not charged. Ritu&apos;s ceiling is ₹10 per rescue.
              </p>
            </section>

            <Breakdown title="Failure reason" groups={data.byReason} names={REASONS} />
            <Breakdown title="Language" groups={data.byLanguage} names={LANGUAGES} />
            <p className="small muted">
              Rescued means the customer confirmed a re-attempt, a corrected address or online payment, and the TMS accepted the write.
              {data.totals.opted_out ? ` ${data.totals.opted_out} customers opted out.` : ""} Numbers refresh every 15 seconds.
            </p>
          </>
        ) : null}
      </div>
    </main>
  );
}

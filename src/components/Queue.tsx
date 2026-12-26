"use client";
// The ops desk's main screen: live list on the left, the conversation in the middle,
// the shipment "label" with its timeline and actions on the right.
import { useEffect, useState } from "react";
import { ago, usePoll } from "@/lib/client";
import { LANGUAGES, REASONS, STATUSES, attemptLabel, outcomeLabel, type WritePayload } from "@/lib/labels";
import { ConversationPane } from "./ConversationPane";

export interface Row {
  id: string; awb: string; status: string; mode: string; language: string; outcome: string | null;
  handoff_reason: string | null; source: string; assigned_to: string | null; started_at: string;
  last_customer_at: string | null; last_agent_at: string | null; brand: string; reason_code: string;
  customer_name: string; city: string | null; last_text: string | null; last_sender: string | null;
  reattempt: WritePayload; // the booked date and slot, if a re-attempt was written
}
interface ListResponse { rows: Row[]; counts: Record<string, number>; pageSize: number }

const STATUS_TABS = ["", "needs_human", "active", "resolved", "closed", "opted_out"];
const EMPTY = { scope: "pilot", status: "", reason: "", language: "", q: "" };

export function Queue() {
  const [filters, setFilters] = useState(EMPTY);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string | null>(null);
  const [show, setShow] = useState<"list" | "conv" | "side">("list");

  // Filters and the open conversation live in the URL, so a desk agent can share a link
  // to exactly what they are looking at. Read once on load, written back on every change.
  const [urlRead, setUrlRead] = useState(false);
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    setFilters({ scope: p.get("scope") ?? "pilot", status: p.get("status") ?? "", reason: p.get("reason") ?? "", language: p.get("language") ?? "", q: p.get("q") ?? "" });
    const open = p.get("c");
    if (open) { setSelected(open); setShow("conv"); }
    setUrlRead(true);
  }, []);
  useEffect(() => {
    if (!urlRead) return;
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) if (v && v !== EMPTY[k as keyof typeof EMPTY]) p.set(k, v);
    if (selected) p.set("c", selected);
    const next = p.toString();
    window.history.replaceState(null, "", next ? `?${next}` : window.location.pathname);
  }, [filters, selected, urlRead]);

  const query = new URLSearchParams({ ...filters, page: String(page) }).toString();
  const { data, error, refresh } = usePoll<ListResponse>(urlRead ? `/api/ops/conversations?${query}` : null, 5000);

  const set = (patch: Partial<typeof EMPTY>) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };
  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  const shown = filters.status ? data?.counts[filters.status] ?? 0 : total;

  return (
    <main id="main" className="desk" data-show={show}>
      <h1 className="sr-only">Conversation queue</h1>
      <section className="pane pane-list" aria-label="Conversations">
        <div className="pane-head">
          <div className="tabs" role="group" aria-label="Filter by status">
            {STATUS_TABS.map((s) => (
              <button key={s || "all"} className="tab" aria-pressed={filters.status === s} onClick={() => set({ status: s })}>
                {s ? STATUSES[s] : "All"}
                <span className="num">{data ? (s ? data.counts[s] ?? 0 : total) : ""}</span>
              </button>
            ))}
          </div>
          <div className="filters">
            <label className="wide">
              <span className="sr-only">Search by AWB or customer name</span>
              <input className="input" type="search" placeholder="Search AWB or name…" autoComplete="off" name="q" value={filters.q} onChange={(e) => set({ q: e.target.value })} />
            </label>
            <label>
              <span className="sr-only">Failure reason</span>
              <select className="input" value={filters.reason} onChange={(e) => set({ reason: e.target.value })}>
                <option value="">Any reason</option>
                {Object.entries(REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label>
              <span className="sr-only">Language</span>
              <select className="input" value={filters.language} onChange={(e) => set({ language: e.target.value })}>
                <option value="">Any language</option>
                {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="wide">
              <span className="sr-only">Which conversations</span>
              <select className="input" value={filters.scope} onChange={(e) => set({ scope: e.target.value })}>
                <option value="pilot">Pilot shipments</option>
                <option value="eval">Automated test runs</option>
                <option value="all">Everything</option>
              </select>
            </label>
          </div>
        </div>
        <div className="pane-body">
          {error ? <p className="empty error" role="alert">{error}</p> : null}
          {data && data.rows.length === 0 ? <p className="empty">No conversations match these filters.</p> : null}
          {!data && !error ? <p className="empty">Loading conversations…</p> : null}
          {data?.rows.map((r) => (
            <button key={r.id} className={r.status === "needs_human" ? "row needs" : "row"} aria-current={selected === r.id}
              onClick={() => { setSelected(r.id); setShow("conv"); }}>
              <span className="row-top">
                <span className="row-name">{r.customer_name}</span>
                <span className="small muted num">{ago(r.last_customer_at ?? r.last_agent_at ?? r.started_at)}</span>
              </span>
              <span className="row-top">
                <span className="small">{r.brand}, {REASONS[r.reason_code] ?? r.reason_code}</span>
                <span className={`status status-${r.status}`}>{r.outcome && r.status === "resolved" ? outcomeLabel(r.outcome) : STATUSES[r.status]}</span>
              </span>
              {r.status === "resolved" && r.reattempt && r.outcome?.includes("reattempt") ? <span className="row-when small">Next attempt {attemptLabel(r.reattempt)}</span> : null}
              <span className="row-last">{r.last_sender === "customer" ? "Customer: " : ""}{r.last_text ?? ""}</span>
            </button>
          ))}
          {data && shown > data.pageSize ? (
            <div className="conv-head">
              <button className="btn btn-quiet" disabled={page === 1} onClick={() => setPage((p) => p - 1)}>Newer</button>
              <span className="small muted num">Page {page} of {Math.ceil(shown / data.pageSize)}</span>
              <button className="btn btn-quiet" disabled={page * data.pageSize >= shown} onClick={() => setPage((p) => p + 1)}>Older</button>
            </div>
          ) : null}
        </div>
      </section>

      {selected ? (
        <ConversationPane key={selected} id={selected} onChanged={refresh} show={show} setShow={setShow} />
      ) : (
        <section className="pane pane-conv"><p className="empty">Pick a conversation from the list to read it, take it over, or change the delivery.</p></section>
      )}
    </main>
  );
}

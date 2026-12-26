// Write-back to the TMS, done so that a shipment is never double-booked.
//
// Three layers protect a write:
//   1. A deterministic idempotency key: the same action on the same shipment, following
//      the same earlier write, always produces the same key, in any process, on any retry.
//   2. Our outbox (ndr.tms_writes) remembers the last write of each kind that the TMS
//      accepted. If the customer confirms the very same thing again, we answer from the
//      outbox and never call the TMS.
//   3. The key is sent as the Idempotency-Key header, so if our process died after the
//      TMS applied the write, the retry is deduplicated on the TMS side.
// When the TMS loses its response to a successful write, we retry with the same key,
// and if that still fails we read the shipment back to see whether the write landed.
//
// Why the key includes the earlier write: a customer may book evening, change to morning,
// then change back to evening. The third write has the same content as the first, but it
// is a new change and must reach the TMS, so it must not reuse the first write's key.
import { createHash } from "node:crypto";
import type { WriteResult } from "./agent/engine";
import { TmsError, type TmsClient, type TmsShipment } from "./tms/client";
import type { Action } from "./types";

export interface WriteRecord {
  status: "pending" | "succeeded" | "rejected" | "failed";
  response: TmsShipment | null;
  lastError: string | null;
}

/** Where write attempts are recorded. Postgres in production, a Map in tests. */
export interface WriteLog {
  /** The most recent write of this kind that the TMS accepted for this shipment, if any. */
  latest(awb: string, type: Action["type"]): Promise<{ key: string; action: Action; response: TmsShipment | null } | null>;
  /** Insert the write if it is new, bump its attempt count, and return what we know about it. */
  begin(key: string, awb: string, action: Action): Promise<WriteRecord>;
  finish(key: string, status: WriteRecord["status"], response: TmsShipment | null, error: string | null): Promise<void>;
}

/** Stable JSON: keys sorted, so the same action always hashes to the same key. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

/**
 * `after` is the key of the write this one replaces (the previous accepted write of the
 * same kind on this shipment). A retry sees the same `after`, so it gets the same key.
 */
export function idempotencyKey(tenantId: string, awb: string, action: Action, after: string | null = null): string {
  const chain = after ? `|after:${after}` : "";
  return `ndr-${createHash("sha256").update(`${tenantId}|${awb}|${canonical(action)}${chain}`).digest("hex").slice(0, 40)}`;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/** Does the shipment, as the TMS now reports it, already show this action? */
export function reflects(action: Action, shipment: TmsShipment): boolean {
  switch (action.type) {
    case "reattempt": return shipment.next_attempt?.date === action.date && shipment.next_attempt?.slot === action.slot;
    case "address_update": return same(shipment.address.line1, action.line1) && shipment.address.pincode === action.pincode;
    case "prepaid": return /^PREPAID/i.test(shipment.payment_mode);
    case "rto": return /^RTO/i.test(shipment.status);
    case "opt_out": return shipment.opted_out === true;
  }
}

function send(tms: TmsClient, awb: string, action: Action, key: string): Promise<TmsShipment> {
  switch (action.type) {
    case "reattempt": return tms.reattempt(awb, { date: action.date, slot: action.slot, note: "Customer confirmed on chat (NDR Rescue)" }, key);
    case "address_update":
      return tms.updateAddress(awb, { line1: action.line1, pincode: action.pincode, ...(action.landmark ? { landmark: action.landmark } : {}), ...(action.city ? { city: action.city } : {}) }, key);
    case "prepaid": return tms.setPrepaid(awb, key);
    case "rto": return tms.markRto(awb, action.reason, key);
    case "opt_out": return tms.optOut(awb, key);
  }
}

export async function executeAction(tms: TmsClient, log: WriteLog, tenantId: string, awb: string, action: Action): Promise<WriteResult & { key: string; shipment?: TmsShipment; deduped?: boolean }> {
  // Is this exactly what we last wrote? Then there should be nothing to write. The outbox
  // is only our memory, though, and the TMS is the source of truth, so look at the shipment:
  // if it still shows the change we are done; if someone has changed it since (the desk,
  // another system), fall through and write it again as a new change.
  const last = await log.latest(awb, action.type);
  if (last && canonical(last.action) === canonical(action)) {
    const current = await tms.getShipment(awb).catch(() => null); // if the TMS cannot be read, trust the outbox
    if (!current || reflects(action, current)) {
      const shipment = current ?? last.response ?? undefined;
      return { ok: true, key: last.key, deduped: true, shipment, data: { payment_link: shipment?.payment_link } };
    }
  }

  const key = idempotencyKey(tenantId, awb, action, last?.key);
  const known = await log.begin(key, awb, action);
  if (known.status === "succeeded") {
    // Two processes raced on the same write and the other one finished first.
    return { ok: true, key, deduped: true, shipment: known.response ?? undefined, data: { payment_link: known.response?.payment_link } };
  }

  try {
    const shipment = await send(tms, awb, action, key);
    await log.finish(key, "succeeded", shipment, null);
    return { ok: true, key, shipment, data: { payment_link: shipment.payment_link } };
  } catch (error) {
    if (!(error instanceof TmsError)) throw error;

    if (!error.uncertain) {
      // The TMS said no (bad date, bad pincode, opted out). Nothing was written.
      await log.finish(key, "rejected", null, error.code);
      return { ok: false, key, code: error.code, message: error.message };
    }

    // We never got an answer. The write may have landed, so look before giving up.
    try {
      const shipment = await tms.getShipment(awb);
      if (reflects(action, shipment)) {
        await log.finish(key, "succeeded", shipment, "confirmed by read-back after lost response");
        return { ok: true, key, shipment, data: { payment_link: shipment.payment_link } };
      }
    } catch {
      // The read-back failed too; fall through and report the write as failed.
    }
    await log.finish(key, "failed", null, error.code);
    return { ok: false, key, code: error.code, message: error.message };
  }
}

/** In-memory outbox for tests and scripts. */
export class MemoryWriteLog implements WriteLog {
  records = new Map<string, WriteRecord & { attempts: number; awb: string; action: Action; finishedAt: number }>();
  private clock = 0;
  async latest(awb: string, type: Action["type"]) {
    const done = [...this.records.entries()]
      .filter(([, r]) => r.status === "succeeded" && r.awb === awb && r.action.type === type)
      .sort((a, b) => b[1].finishedAt - a[1].finishedAt)[0];
    return done ? { key: done[0], action: done[1].action, response: done[1].response } : null;
  }
  async begin(key: string, awb: string, action: Action): Promise<WriteRecord> {
    const r = this.records.get(key) ?? { status: "pending" as const, response: null, lastError: null, attempts: 0, awb, action, finishedAt: 0 };
    r.attempts++;
    this.records.set(key, r);
    return r;
  }
  async finish(key: string, status: WriteRecord["status"], response: TmsShipment | null, error: string | null): Promise<void> {
    const r = this.records.get(key);
    if (r) Object.assign(r, { status, response, lastError: error, finishedAt: ++this.clock });
  }
}

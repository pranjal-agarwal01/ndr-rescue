// Write-back to the TMS, done so that a shipment is never double-booked.
//
// Three layers protect a write:
//   1. A deterministic idempotency key: the same action on the same shipment always
//      produces the same key, in any process, on any retry.
//   2. Our outbox (ndr.tms_writes) has a unique index on that key. If we already know
//      the write succeeded, we return the stored result and never call the TMS again.
//   3. The key is sent as the Idempotency-Key header, so if our process died after the
//      TMS applied the write, the retry is deduplicated on the TMS side.
// When the TMS loses its response to a successful write, we retry with the same key,
// and if that still fails we read the shipment back to see whether the write landed.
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

export function idempotencyKey(tenantId: string, awb: string, action: Action): string {
  return `ndr-${createHash("sha256").update(`${tenantId}|${awb}|${canonical(action)}`).digest("hex").slice(0, 40)}`;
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
  const key = idempotencyKey(tenantId, awb, action);
  const known = await log.begin(key, awb, action);
  if (known.status === "succeeded") {
    // Already written. Answer from the outbox; the TMS is not called again.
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
  records = new Map<string, WriteRecord & { attempts: number }>();
  async begin(key: string): Promise<WriteRecord> {
    const r = this.records.get(key) ?? { status: "pending" as const, response: null, lastError: null, attempts: 0 };
    r.attempts++;
    this.records.set(key, r);
    return r;
  }
  async finish(key: string, status: WriteRecord["status"], response: TmsShipment | null, error: string | null): Promise<void> {
    const r = this.records.get(key);
    if (r) Object.assign(r, { status, response, lastError: error });
  }
}

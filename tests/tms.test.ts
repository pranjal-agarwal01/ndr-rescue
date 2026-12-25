// TMS client and write-back, tested against a small in-memory fake of the sandbox that
// can throw 500s, rate limit, and lose the response to a write that succeeded.
import { describe, expect, it } from "vitest";
import { MemoryLimiter, TmsClient, TmsError, type TmsShipment } from "@/lib/tms/client";
import { executeAction, idempotencyKey, MemoryWriteLog, reflects } from "@/lib/writeback";
import type { Action } from "@/lib/types";

interface Call { method: string; path: string; key: string | null }

function fakeTms(plan: { failFirst?: number; rateLimitFirst?: number; loseResponses?: number; alwaysDown?: boolean; reject?: { status: number; code: string } } = {}) {
  const calls: Call[] = [];
  const seenKeys = new Map<string, TmsShipment>();
  const shipment: TmsShipment = { awb: "AWB1", status: "NDR", payment_mode: "COD", address: { line1: "108, Civil Lines", pincode: "400013" }, next_attempt: null, opted_out: false, timeline: [] };
  let { failFirst = 0, rateLimitFirst = 0, loseResponses = 0 } = plan;
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });

  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url).replace("https://tms.test", "");
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const key = headers["idempotency-key"] ?? null;
    calls.push({ method: init?.method ?? "GET", path, key });
    if (plan.alwaysDown) return json(500, { error: { code: "BOOM" } });
    if (rateLimitFirst-- > 0) return json(429, { error: { code: "RATE_LIMITED" } }, { "retry-after": "1" });
    if (failFirst-- > 0) return json(500, { error: { code: "BOOM" } });
    if (plan.reject) return json(plan.reject.status, { error: { code: plan.reject.code, message: "no" } });

    if (init?.method === "POST" && path.endsWith("/reattempt")) {
      const body = JSON.parse(String(init.body));
      if (key && seenKeys.has(key)) return json(200, seenKeys.get(key)); // the TMS dedupes on the key
      shipment.status = "REATTEMPT_SCHEDULED";
      shipment.next_attempt = { date: body.date, slot: body.slot };
      shipment.timeline!.push({ at: "now", event: "REATTEMPT_SCHEDULED", detail: `${body.date} ${body.slot}` });
      if (key) seenKeys.set(key, structuredClone(shipment));
      if (loseResponses-- > 0) return json(502, { error: { code: "BAD_GATEWAY" } }); // applied, but the answer is lost
      return json(200, shipment);
    }
    if (path.startsWith("/v1/ndr")) {
      const page = Number(new URL(`https://x${path}`).searchParams.get("page") ?? 1);
      return json(200, { data: [{ awb: `A${page}` }], page, per_page: 1, total: 3, next_page: page < 3 ? page + 1 : null });
    }
    return json(200, shipment);
  }) as typeof fetch;

  const sleeps: number[] = [];
  const client = new TmsClient({
    baseUrl: "https://tms.test", apiKey: "k", keyId: "k1", fetchImpl,
    limiter: { acquire: async () => {} },
    sleep: async (ms) => { sleeps.push(ms); },
    random: () => 0.5,
  });
  return { client, calls, sleeps, shipment };
}

const REATTEMPT: Action = { type: "reattempt", date: "2026-12-26", slot: "evening" };
const bookings = (s: TmsShipment) => s.timeline!.filter((t) => t.event === "REATTEMPT_SCHEDULED").length;

describe("TMS client", () => {
  it("retries 5xx with growing backoff and then succeeds", async () => {
    const t = fakeTms({ failFirst: 2 });
    await expect(t.client.getShipment("AWB1")).resolves.toMatchObject({ awb: "AWB1" });
    expect(t.calls).toHaveLength(3);
    expect(t.sleeps).toEqual([150, 300]); // 0.5 x 300ms, 0.5 x 600ms
  });

  it("waits for Retry-After on a 429 and does not count it as a failure", async () => {
    const t = fakeTms({ rateLimitFirst: 2 });
    await t.client.getShipment("AWB1");
    expect(t.calls).toHaveLength(3);
    expect(t.sleeps).toEqual([1050, 1050]);
  });

  it("gives up after the attempt limit and says the outcome is uncertain", async () => {
    const t = fakeTms({ alwaysDown: true });
    const error = await t.client.getShipment("AWB1").catch((e) => e);
    expect(error).toBeInstanceOf(TmsError);
    expect(error).toMatchObject({ code: "UNAVAILABLE", uncertain: true });
    expect(t.calls).toHaveLength(5);
  });

  it("does not retry a definite 4xx", async () => {
    const t = fakeTms({ reject: { status: 422, code: "SUNDAY" } });
    const error = await t.client.reattempt("AWB1", { date: "2026-12-27", slot: "morning", note: "" }, "key-1").catch((e) => e);
    expect(error).toMatchObject({ code: "SUNDAY", status: 422, uncertain: false });
    expect(t.calls).toHaveLength(1);
  });

  it("sends the same Idempotency-Key on every retry of a write", async () => {
    const t = fakeTms({ failFirst: 2 });
    await t.client.reattempt("AWB1", { date: "2026-12-26", slot: "evening", note: "" }, "key-1");
    expect(t.calls.map((c) => c.key)).toEqual(["key-1", "key-1", "key-1"]);
  });

  it("walks every page of the NDR feed", async () => {
    const t = fakeTms();
    const awbs: string[] = [];
    for await (const page of t.client.allNdr("open")) awbs.push(...page.data.map((n) => n.awb));
    expect(awbs).toEqual(["A1", "A2", "A3"]);
  });
});

describe("rate limiter", () => {
  it("never lets more than 30 requests through in any minute", async () => {
    let now = 0;
    const limiter = new MemoryLimiter(5, 0.4, async (ms) => { now += ms; }, () => now);
    const sent: number[] = [];
    for (let i = 0; i < 120; i++) { await limiter.acquire("k"); sent.push(now); }
    const worstMinute = Math.max(...sent.map((start) => sent.filter((t) => t >= start && t < start + 60_000).length));
    expect(worstMinute).toBeLessThanOrEqual(30);
  });
});

describe("idempotent write-back", () => {
  it("derives the same key for the same action and a different key for a different one", () => {
    expect(idempotencyKey("t1", "AWB1", REATTEMPT)).toBe(idempotencyKey("t1", "AWB1", { slot: "evening", date: "2026-12-26", type: "reattempt" }));
    expect(idempotencyKey("t1", "AWB1", REATTEMPT)).not.toBe(idempotencyKey("t1", "AWB1", { ...REATTEMPT, slot: "morning" }));
    expect(idempotencyKey("t1", "AWB1", REATTEMPT)).not.toBe(idempotencyKey("t1", "AWB2", REATTEMPT));
  });

  it("books once when the same write is executed twice", async () => {
    const t = fakeTms();
    const log = new MemoryWriteLog();
    const first = await executeAction(t.client, log, "t1", "AWB1", REATTEMPT);
    const second = await executeAction(t.client, log, "t1", "AWB1", REATTEMPT);
    expect(first.ok && second.ok).toBe(true);
    expect(second.deduped).toBe(true);
    expect(t.calls.filter((c) => c.method === "POST")).toHaveLength(1); // the TMS was called once
    expect(bookings(t.shipment)).toBe(1);
  });

  it("books once when the TMS loses the response to a write that succeeded", async () => {
    const t = fakeTms({ loseResponses: 1 });
    const result = await executeAction(t.client, new MemoryWriteLog(), "t1", "AWB1", REATTEMPT);
    expect(result.ok).toBe(true);
    expect(t.calls.filter((c) => c.method === "POST")).toHaveLength(2); // retried...
    expect(new Set(t.calls.map((c) => c.key))).toEqual(new Set(["" + result.key])); // ...with the same key
    expect(bookings(t.shipment)).toBe(1); // ...and still one booking
  });

  it("books once even if our process forgot the first attempt (fresh outbox, same key)", async () => {
    const t = fakeTms();
    await executeAction(t.client, new MemoryWriteLog(), "t1", "AWB1", REATTEMPT);
    await executeAction(t.client, new MemoryWriteLog(), "t1", "AWB1", REATTEMPT); // e.g. after a crash
    expect(bookings(t.shipment)).toBe(1);
  });

  it("reads the shipment back when every retry of a write loses its response", async () => {
    const t = fakeTms({ loseResponses: 99 });
    const result = await executeAction(t.client, new MemoryWriteLog(), "t1", "AWB1", REATTEMPT);
    expect(result.ok).toBe(true); // confirmed by read-back
    expect(bookings(t.shipment)).toBe(1);
  });

  it("reports a rejected write without retrying it", async () => {
    const t = fakeTms({ reject: { status: 409, code: "OPTED_OUT" } });
    const result = await executeAction(t.client, new MemoryWriteLog(), "t1", "AWB1", REATTEMPT);
    expect(result).toMatchObject({ ok: false, code: "OPTED_OUT" });
    expect(t.calls).toHaveLength(1);
  });

  it("knows what each action looks like on the shipment", () => {
    const base: TmsShipment = { awb: "A", status: "NDR", payment_mode: "COD", address: { line1: "X", pincode: "400021" }, next_attempt: null, opted_out: false };
    expect(reflects(REATTEMPT, { ...base, next_attempt: { date: "2026-12-26", slot: "evening" } })).toBe(true);
    expect(reflects(REATTEMPT, base)).toBe(false);
    expect(reflects({ type: "prepaid" }, { ...base, payment_mode: "PREPAID_PENDING" })).toBe(true);
    expect(reflects({ type: "rto", reason: "" }, { ...base, status: "RTO_CONFIRMED" })).toBe(true);
    expect(reflects({ type: "opt_out" }, { ...base, opted_out: true })).toBe(true);
  });
});

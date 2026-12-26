// Client for the Dellivery TMS. The sandbox is rate limited (30 requests a minute per key),
// returns random 500s, and can lose the response to a write that actually succeeded.
// This client deals with all three:
//   - every call first takes a token from a rate limiter, and a 429 waits for Retry-After
//   - 5xx, timeouts and network errors are retried with exponential backoff and jitter
//   - a write sends the same Idempotency-Key on every retry, so the TMS applies it once
import type { NdrEvent, Slot } from "../types";

export interface RateLimiter {
  /** Resolves when the caller may send one request for this key. */
  acquire(keyId: string): Promise<void>;
}

export class TmsError extends Error {
  constructor(
    public code: string,
    public status: number,
    message: string,
    /** true when the request may have reached the TMS but we never saw a definite answer */
    public uncertain = false,
  ) {
    super(message);
    this.name = "TmsError";
  }
}

export interface TmsShipment {
  awb: string;
  brand?: string;
  status: string;
  payment_mode: string;
  cod_amount?: number;
  address: { line1: string; landmark?: string; city?: string; pincode: string };
  next_attempt: { date: string; slot: Slot } | null;
  opted_out: boolean;
  payment_link?: string | null;
  timeline?: { at: string; event: string; detail: string }[];
}

export interface NdrPage {
  data: NdrEvent[];
  page: number;
  per_page: number;
  total: number;
  next_page: number | null;
}

export interface TmsAttempt {
  method: string;
  path: string;
  attempt: number;
  status: number | "network_error" | "timeout";
  ms: number;
}

export interface TmsClientOptions {
  baseUrl: string;
  apiKey: string;
  /** Stable, non-secret id for the key (a hash), used by the rate limiter. */
  keyId: string;
  limiter: RateLimiter;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  maxAttempts?: number; // attempts per request for 5xx / network failures
  timeoutMs?: number; // per attempt
  deadlineMs?: number; // whole request including waits
  onAttempt?: (a: TmsAttempt) => void;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class TmsClient {
  private o: Required<Omit<TmsClientOptions, "onAttempt">> & Pick<TmsClientOptions, "onAttempt">;

  constructor(options: TmsClientOptions) {
    this.o = {
      fetchImpl: fetch,
      sleep: realSleep,
      random: Math.random,
      maxAttempts: 5,
      timeoutMs: 8_000,
      deadlineMs: 40_000,
      ...options,
      baseUrl: options.baseUrl.replace(/\/+$/, ""),
    };
  }

  private async request<T>(method: "GET" | "POST", path: string, opts: { body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
    const { fetchImpl, sleep, random, maxAttempts, timeoutMs, deadlineMs } = this.o;
    let deadline = Date.now() + deadlineMs;
    const headers: Record<string, string> = { authorization: `Bearer ${this.o.apiKey}`, accept: "application/json" };
    if (opts.body !== undefined) headers["content-type"] = "application/json";
    if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;

    let failures = 0; // 5xx / network / timeout
    let throttles = 0; // 429
    let lastProblem = "no attempt made";

    while (true) {
      if (Date.now() >= deadline) throw new TmsError("DEADLINE", 0, `TMS did not answer in time (${lastProblem})`, failures > 0);
      // Queueing behind our own rate limiter is not the TMS being slow, so it does not use up
      // the deadline. Without this, a burst of conversations would wait a minute for a token
      // and then give up on the first random 500 instead of retrying it.
      const queuedAt = Date.now();
      await this.o.limiter.acquire(this.o.keyId);
      deadline += Date.now() - queuedAt;

      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response | null = null;
      let problem: TmsAttempt["status"] = "network_error";
      try {
        response = await fetchImpl(`${this.o.baseUrl}${path}`, {
          method,
          headers,
          body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
          signal: controller.signal,
        });
      } catch (error) {
        problem = error instanceof Error && error.name === "AbortError" ? "timeout" : "network_error";
      } finally {
        clearTimeout(timer);
      }
      this.o.onAttempt?.({ method, path, attempt: failures + throttles + 1, status: response ? response.status : problem, ms: Date.now() - started });

      if (response?.ok) return (await response.json()) as T;

      if (response?.status === 429) {
        // The server tells us when to come back. Throttling is not a failure of the request.
        const retryAfter = Number(response.headers.get("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2_000;
        lastProblem = "429 rate limited";
        if (++throttles > 8) throw new TmsError("RATE_LIMITED", 429, "TMS kept rate limiting us");
        await sleep(Math.min(wait, Math.max(0, deadline - Date.now())) + 50);
        continue;
      }

      if (response && response.status >= 400 && response.status < 500) {
        // A definite "no" from the TMS (bad date, bad pincode, opted out...). Never retried.
        const body = (await response.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
        throw new TmsError(body?.error?.code ?? `HTTP_${response.status}`, response.status, body?.error?.message ?? `TMS returned ${response.status}`);
      }

      // 5xx, timeout or network error: the request may or may not have been applied.
      lastProblem = response ? `HTTP ${response.status}` : problem;
      if (++failures >= maxAttempts) throw new TmsError("UNAVAILABLE", response?.status ?? 0, `TMS failed ${failures} times (${lastProblem})`, true);
      // Exponential backoff with full jitter: 0..300ms, 0..600ms, 0..1.2s, capped at 4s.
      const backoff = random() * Math.min(4_000, 300 * 2 ** (failures - 1));
      await sleep(Math.min(backoff, Math.max(0, deadline - Date.now())));
    }
  }

  // ---------- reads ----------
  listNdr(params: { status?: "open" | "closed"; page?: number; perPage?: number } = {}): Promise<NdrPage> {
    const q = new URLSearchParams({ page: String(params.page ?? 1), per_page: String(params.perPage ?? 50) });
    if (params.status) q.set("status", params.status);
    return this.request("GET", `/v1/ndr?${q}`);
  }

  /** Walk every page until next_page is null. */
  async *allNdr(status?: "open" | "closed", startPage = 1): AsyncGenerator<NdrPage> {
    let page: number | null = startPage;
    while (page) {
      const result: NdrPage = await this.listNdr({ status, page });
      yield result;
      page = result.next_page;
    }
  }

  async getNdr(awb: string): Promise<NdrEvent | null> {
    const page = await this.request<NdrPage>("GET", `/v1/ndr?awb=${encodeURIComponent(awb)}`);
    return page.data[0] ?? null;
  }

  getShipment(awb: string): Promise<TmsShipment> {
    return this.request("GET", `/v1/shipments/${encodeURIComponent(awb)}`);
  }

  checkPincode(pincode: string): Promise<{ pincode: string; valid: boolean; serviceable: boolean }> {
    return this.request("GET", `/v1/pincodes/${encodeURIComponent(pincode)}`);
  }

  // ---------- writes (always with an idempotency key) ----------
  private write(awb: string, action: string, body: unknown, idempotencyKey: string): Promise<TmsShipment> {
    return this.request("POST", `/v1/shipments/${encodeURIComponent(awb)}/${action}`, { body, idempotencyKey });
  }
  reattempt(awb: string, body: { date: string; slot: Slot; note: string }, key: string) { return this.write(awb, "reattempt", body, key); }
  updateAddress(awb: string, body: { line1: string; landmark?: string; city?: string; pincode: string }, key: string) { return this.write(awb, "address", body, key); }
  setPrepaid(awb: string, key: string) { return this.write(awb, "payment-mode", { mode: "prepaid" }, key); }
  markRto(awb: string, reason: string, key: string) { return this.write(awb, "rto", { reason }, key); }
  optOut(awb: string, key: string) { return this.write(awb, "opt-out", {}, key); }

  // ---------- setup and testing ----------
  registerWebhook(url: string): Promise<{ url: string }> {
    return this.request("POST", "/v1/webhooks", { body: { url } });
  }
  createSandboxNdr(body: { reason_code: string; language: string; customer_name: string }): Promise<NdrEvent> {
    return this.request("POST", "/v1/sandbox/ndr", { body });
  }
}

/** In-process token bucket. Used by tests and scripts; production uses the Postgres limiter. */
export class MemoryLimiter implements RateLimiter {
  private buckets = new Map<string, { tokens: number; at: number }>();
  constructor(
    private capacity = 5,
    private perSecond = 0.4,
    private sleep: (ms: number) => Promise<void> = realSleep,
    private clock: () => number = Date.now,
  ) {}

  async acquire(keyId: string): Promise<void> {
    while (true) {
      const now = this.clock();
      const b = this.buckets.get(keyId) ?? { tokens: this.capacity, at: now };
      b.tokens = Math.min(this.capacity, b.tokens + ((now - b.at) / 1000) * this.perSecond);
      b.at = now;
      this.buckets.set(keyId, b);
      if (b.tokens >= 1) {
        b.tokens -= 1;
        return;
      }
      await this.sleep(Math.ceil(((1 - b.tokens) / this.perSecond) * 1000));
    }
  }
}

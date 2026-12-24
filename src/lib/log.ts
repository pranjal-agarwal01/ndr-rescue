// Structured logs with PII scrubbed. Message bodies are never passed in; ids and
// event names are. Anything that does slip through is redacted.
import { redact } from "./pii";

export function log(event: string, fields: Record<string, unknown> = {}): void {
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    // Ids and AWBs are not personal data and are needed to trace a problem.
    safe[k] = typeof v === "string" && !/(^|_)(id|awb|key)$/i.test(k) ? redact(v) : v;
  }
  console.log(JSON.stringify({ t: new Date().toISOString(), event, ...safe }));
}

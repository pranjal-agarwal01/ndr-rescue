// Plays scripted customers against the pilot so the console has something real to show.
//   npm run simulate -- --limit 200 --reply-rate 0.6
// Each chosen conversation gets the customer turns of a sample conversation (from the
// pilot pack) with the same failure reason and a fitting language. Everything goes
// through the normal pipeline: real understanding, real TMS write-backs, rate limited.
// The remaining conversations stay silent and flow into reminder -> desk.
import { readFileSync } from "node:fs";
import { sql } from "../src/lib/db";
import type { SampleConversation } from "../src/lib/eval/run";
import { customerMessage } from "../src/lib/service";

const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const limit = Number(arg("limit", "100"));
const replyRate = Number(arg("reply-rate", "0.6"));

const samples: SampleConversation[] = readFileSync("data/sample_conversations.jsonl", "utf8")
  .split("\n").filter(Boolean).map((line) => JSON.parse(line)).filter((s: SampleConversation) => s.customer_turns.length > 0);

/** Which sample languages fit a customer whose TMS record says this preferred language? */
function languagesFor(preferred: string | null): string[] {
  if (preferred === "ta") return ["ta"];
  if (preferred === "hi") return ["hi", "hinglish", "hinglish"]; // many "Hindi" customers type in Roman script
  if (preferred === "en") return ["en"];
  return ["en", "hinglish"];
}
const pick = <T,>(items: T[]): T => items[Math.floor(Math.random() * items.length)];

const todo = await sql()<{ id: string; reason_code: string; preferred_language: string | null }[]>`
  select c.id, sh.reason_code, sh.preferred_language
  from conversations c join shipments sh on sh.id = c.shipment_id
  where c.source = 'poll' and c.status = 'active' and c.first_reply_at is null and c.mode = 'agent'
  order by random() limit ${limit}`;

let replied = 0;
let silent = 0;
for (const conv of todo) {
  if (Math.random() > replyRate) { silent++; continue; }
  const langs = languagesFor(conv.preferred_language);
  const pool = samples.filter((s) => s.reason_code === conv.reason_code && langs.includes(s.language));
  if (pool.length === 0) { silent++; continue; }
  const script = pick(pool);
  for (const turn of script.customer_turns) {
    const result = await customerMessage(conv.id, turn);
    if (!result || result.replies.length === 0) break; // opted out, closed or busy: stop talking
  }
  replied++;
  if (replied % 10 === 0) console.log(`${replied} customers replied, ${silent} stayed silent`);
}
console.log(`Done: ${replied} customers replied, ${silent} stayed silent, of ${todo.length} conversations.`);
await sql().end();

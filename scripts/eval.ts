// G1 eval harness: npm run eval [-- --mode rules|llm] [-- --limit 50]
// Scores outcome accuracy on the 300 sample conversations and reports the LLM cost
// per rescued shipment. Results are written to eval/results-<mode>.json.
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { runSample, summarize, type EvalRow, type SampleConversation } from "../src/lib/eval/run";
import { llmConfigured } from "../src/lib/nlu/llm";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const mode = (arg("mode") ?? (llmConfigured() ? "llm" : "rules")) as "llm" | "rules";
if (mode === "llm" && !llmConfigured()) {
  console.error("No AZURE_OPENAI_API_KEY and AZURE_OPENAI_ENDPOINT set. Run with --mode rules, or set them.");
  process.exit(1);
}
const limit = Number(arg("limit") ?? 0);
const usdInr = Number(process.env.USD_INR ?? 88);
// A fixed Monday morning (IST), so "tomorrow" and "day after" never land on a Sunday.
const now = new Date("2026-12-21T04:30:00Z");

const samples: SampleConversation[] = readFileSync("data/sample_conversations.jsonl", "utf8")
  .split("\n").filter(Boolean).map((line) => JSON.parse(line));
const todo = limit ? samples.slice(0, limit) : samples;

const rows: EvalRow[] = [];
const workers = mode === "llm" ? 6 : 1;
let next = 0;
await Promise.all(
  Array.from({ length: workers }, async () => {
    while (next < todo.length) {
      const sample = todo[next++];
      rows.push(await runSample(sample, { useLlm: mode === "llm", now }));
    }
  }),
);
rows.sort((a, b) => a.id.localeCompare(b.id));

const summary = summarize(rows, mode, usdInr);
const pct = (g: { total: number; passed: number }) => `${g.passed}/${g.total} (${((100 * g.passed) / g.total).toFixed(1)}%)`;

console.log(`\nMode: ${mode}   Outcome accuracy: ${pct(summary)}`);
console.log("\nBy gold action:");
for (const [k, g] of Object.entries(summary.byAction)) console.log(`  ${k.padEnd(16)} ${pct(g)}`);
console.log("\nBy language:");
for (const [k, g] of Object.entries(summary.byLanguage)) console.log(`  ${k.padEnd(16)} ${pct(g)}`);
console.log(`\nLLM calls: ${summary.llmCalls}   LLM cost: $${summary.costUsd.toFixed(4)}`);
if (summary.costInrPerRescued != null) {
  console.log(`Rescued: ${summary.rescued}   LLM cost per rescued shipment: ₹${summary.costInrPerRescued.toFixed(4)} (at ₹${usdInr}/$)`);
}
if (summary.failures.length) {
  console.log("\nFailures:");
  for (const f of summary.failures) console.log(`  ${f.id} [${f.language}] gold=${f.gold} got=${f.got}: ${f.why}`);
}

mkdirSync("eval", { recursive: true });
writeFileSync(`eval/results-${mode}.json`, JSON.stringify({ ranAt: new Date().toISOString(), usdInr, ...summary }, null, 2));
console.log(`\nSaved eval/results-${mode}.json`);

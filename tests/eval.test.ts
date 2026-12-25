// Regression guard: the rule-based fallback alone must keep solving the sample
// conversations from the pilot pack. (The live agent uses the LLM first; this test
// proves the agent still works if the LLM is unavailable.)
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runSample, summarize, type SampleConversation } from "@/lib/eval/run";

describe("sample conversations, rules only", () => {
  it("gets at least 97% of outcomes right", async () => {
    const samples: SampleConversation[] = readFileSync("data/sample_conversations.jsonl", "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const now = new Date("2026-12-21T04:30:00Z"); // a Monday morning in IST
    const rows = [];
    for (const s of samples) rows.push(await runSample(s, { useLlm: false, now }));
    const summary = summarize(rows, "rules", 88);
    expect(summary.failures.map((f) => `${f.id}: ${f.why}`)).toEqual([]);
    expect(summary.accuracy).toBeGreaterThanOrEqual(0.97);
  });
});

import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MailRules } from "./rules.ts";

export type SpendEvent = {
  inputTokens: number;
  outputTokens: number;
  webSearches: number;
};

export type SpendSummary = SpendEvent & { usd: number };

export function summarizeSpend(events: SpendEvent[], rules: Pick<MailRules, "priceInputPerMillion" | "priceOutputPerMillion" | "priceWebSearch">): SpendSummary {
  const totals = events.reduce<SpendEvent>((sum, event) => ({
    inputTokens: sum.inputTokens + event.inputTokens,
    outputTokens: sum.outputTokens + event.outputTokens,
    webSearches: sum.webSearches + event.webSearches,
  }), { inputTokens: 0, outputTokens: 0, webSearches: 0 });
  const usd = totals.inputTokens / 1_000_000 * rules.priceInputPerMillion
    + totals.outputTokens / 1_000_000 * rules.priceOutputPerMillion
    + totals.webSearches * rules.priceWebSearch;
  return { ...totals, usd };
}

export function formatSpend(summary: SpendSummary): string {
  return `Tokens entrada ${summary.inputTokens} · salida ${summary.outputTokens} · búsquedas ${summary.webSearches} · USD ${summary.usd.toFixed(4)}`;
}

export function readSpendLog(text: string): SpendEvent[] {
  const events: SpendEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) {
      continue;
    }
    try {
      const parsed = JSON.parse(line) as Partial<SpendEvent>;
      events.push({
        inputTokens: numberOrZero(parsed.inputTokens),
        outputTokens: numberOrZero(parsed.outputTokens),
        webSearches: numberOrZero(parsed.webSearches),
      });
    } catch {
      continue;
    }
  }
  return events;
}

export function readSpendFile(path: string): SpendEvent[] {
  try {
    return readSpendLog(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
}

export function appendSpend(path: string, event: SpendEvent): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify({ ...event, at: new Date().toISOString() })}\n`);
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

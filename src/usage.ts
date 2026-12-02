import type { Db } from './db/index.js';
import type { Prices } from './config.js';

export type UsageRecord = {
  brandId: number | null;
  runId: number | null;
  purpose: 'ask' | 'order' | 'suggest';
  model: string;
  inputTokens: number;
  outputTokens: number;
};

/** Estimated cost in USD, or null when no price is configured for the model (shown as "unknown"). */
export function estimateCost(prices: Prices, model: string, inputTokens: number, outputTokens: number): number | null {
  const p = prices[model];
  if (!p) return null;
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

export function recordUsage(db: Db, prices: Prices, u: UsageRecord): number | null {
  const cost = estimateCost(prices, u.model, u.inputTokens, u.outputTokens);
  db.prepare('INSERT INTO ai_usage (brand_id, run_id, purpose, model, tokens_in, tokens_out, cost_usd) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    u.brandId, u.runId, u.purpose, u.model, u.inputTokens, u.outputTokens, cost);
  return cost;
}

/** askCalls: questions asked (what the call limit counts); costUsd: every AI call of the run, helper included. */
export function runSpend(db: Db, runId: number): { askCalls: number; calls: number; costUsd: number; unknownCostCalls: number } {
  const r = db
    .prepare("SELECT count(*) AS calls, sum(CASE WHEN purpose = 'ask' THEN 1 ELSE 0 END) AS ask, coalesce(sum(cost_usd), 0) AS cost, sum(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unknown FROM ai_usage WHERE run_id = ?")
    .get(runId) as { calls: number; ask: number | null; cost: number; unknown: number | null };
  return { askCalls: r.ask ?? 0, calls: r.calls, costUsd: r.cost, unknownCostCalls: r.unknown ?? 0 };
}

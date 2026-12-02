import type { Config } from '../config.js';
import type { Db } from '../db/index.js';
import { tx } from '../db/index.js';
import type { AiClient } from '../ai/index.js';
import { audit } from '../audit.js';
import { enqueue } from '../jobs/queue.js';
import { PermanentJobError } from '../jobs/runner.js';
import { askEngine, citationDomain, EngineError } from '../engines/index.js';
import { findMentions, orderRecommendations, type Entity } from '../analysis/mentions.js';
import { getBrand, getCompetitors, getQuestions, nextRunAt } from '../brands/repo.js';
import { recordUsage, runSpend } from '../usage.js';

export class RunRefused extends Error {}

export type RunDeps = { db: Db; config: Config; ai: AiClient | null; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> };

/** Starts a run: every active question × every chosen assistant, one job each. One run per brand at a time. */
export function startRun(db: Db, config: Config, brandId: number, trigger: 'manual' | 'schedule' | 'demo', userId: number | null = null): number {
  return tx(db, () => {
    const brand = getBrand(db, brandId);
    if (!brand) throw new RunRefused('Brand not found');
    if (db.prepare("SELECT 1 FROM runs WHERE brand_id = ? AND status = 'running'").get(brandId)) throw new RunRefused('A run for this brand is already in progress');
    const available = new Set(config.engines.map((e) => e.id));
    const engines = brand.engines.filter((id) => available.has(id));
    if (!engines.length) throw new RunRefused('Choose at least one AI assistant for this brand (Settings shows which are set up)');
    const questions = getQuestions(db, brandId, true);
    if (!questions.length) throw new RunRefused('Add at least one question first');
    const calls = engines.length * questions.length;
    if (calls > config.maxCallsPerRun) throw new RunRefused(`This run would make ${calls} AI calls; the limit is ${config.maxCallsPerRun} (MAX_CALLS_PER_RUN). Use fewer questions or assistants.`);
    if (config.maxCostPerRunUsd !== null) {
      // A cost limit only works if every model that will be called has a price.
      const models = [...new Set([...config.engines.filter((e) => engines.includes(e.id)).map((e) => e.model), ...(config.ai ? [config.ai.textModel] : [])])];
      const unpriced = models.filter((m) => !config.prices[m]);
      if (unpriced.length) throw new RunRefused(`A cost limit is set but these models have no price in AI_PRICES: ${unpriced.join(', ')}. Add prices or remove MAX_COST_PER_RUN_USD.`);
    }

    const runId = Number(db.prepare('INSERT INTO runs (brand_id, trigger) VALUES (?, ?)').run(brandId, trigger).lastInsertRowid);
    const kinds = new Map(config.engines.map((e) => [e.id, e.kind]));
    const ins = db.prepare('INSERT INTO results (run_id, question_id, question_text, engine_id, engine_kind) VALUES (?, ?, ?, ?, ?)');
    for (const q of questions) {
      for (const id of engines) {
        const resultId = Number(ins.run(runId, q.id, q.text, id, kinds.get(id)!).lastInsertRowid);
        enqueue(db, 'ask', { resultId });
      }
    }
    if (brand.schedule !== 'off') db.prepare('UPDATE brands SET next_run_at = ? WHERE id = ?').run(nextRunAt(brand.schedule), brandId);
    audit(db, userId, 'run.start', 'brand', brandId, { runId, trigger, calls });
    return runId;
  });
}

type ResultRow = { id: number; run_id: number; question_text: string; engine_id: string; status: string; brand_id: number; run_status: string };

function finishIfComplete(db: Db, runId: number): void {
  const pending = db.prepare("SELECT count(*) AS n FROM results WHERE run_id = ? AND status = 'pending'").get(runId) as { n: number };
  if (pending.n === 0) db.prepare("UPDATE runs SET status = CASE WHEN status = 'running' THEN 'done' ELSE status END, finished_at = coalesce(finished_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ?").run(runId);
}

export function stopRun(db: Db, runId: number, note: string): void {
  tx(db, () => {
    db.prepare("UPDATE results SET status = 'skipped', error = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE run_id = ? AND status = 'pending'").run(note, runId);
    db.prepare("UPDATE runs SET status = 'stopped', note = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'running'").run(note, runId);
  });
}

export function failResult(db: Db, resultId: number, message: string): void {
  const r = db.prepare('SELECT run_id FROM results WHERE id = ?').get(resultId) as { run_id: number } | undefined;
  if (!r) return;
  db.prepare("UPDATE results SET status = 'failed', error = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'pending'").run(message.slice(0, 500), resultId);
  finishIfComplete(db, r.run_id);
}

/** One question to one assistant. Runs at most once per result: a finished or skipped result is never asked again. */
export async function askJob(deps: RunDeps, resultId: number): Promise<void> {
  const { db, config } = deps;
  const r = db
    .prepare('SELECT r.id, r.run_id, r.question_text, r.engine_id, r.status, u.brand_id, u.status AS run_status FROM results r JOIN runs u ON u.id = r.run_id WHERE r.id = ?')
    .get(resultId) as ResultRow | undefined;
  if (!r || r.status !== 'pending') return;
  if (r.run_status !== 'running') {
    failResult(db, r.id, 'Run was stopped');
    return;
  }

  const spend = runSpend(db, r.run_id);
  if (spend.askCalls >= config.maxCallsPerRun || (config.maxCostPerRunUsd !== null && spend.costUsd >= config.maxCostPerRunUsd)) {
    stopRun(db, r.run_id, 'Stopped: spending limit for one run reached');
    return;
  }

  const engine = config.engines.find((e) => e.id === r.engine_id);
  if (!engine) {
    failResult(db, r.id, 'This AI assistant is no longer set up');
    return;
  }

  // One attempt per result. askEngine already retried what never reached the provider; anything else
  // (timeout, empty or unreadable reply) may have been billed, so it is recorded as failed, not re-asked.
  let answer;
  try {
    answer = await askEngine(engine, r.question_text, { fetch: deps.fetch, sleep: deps.sleep });
  } catch (e) {
    const message = e instanceof EngineError ? e.message : `Unexpected error: ${(e as Error).message}`;
    if (e instanceof EngineError && e.usage) recordUsage(db, config.prices, { brandId: r.brand_id, runId: r.run_id, purpose: 'ask', model: engine.model, ...e.usage });
    failResult(db, r.id, message);
    throw new PermanentJobError(message);
  }
  recordUsage(db, config.prices, { brandId: r.brand_id, runId: r.run_id, purpose: 'ask', model: engine.model, ...answer.usage });

  let ordered: string[] = [];
  if (deps.ai) {
    try {
      ordered = await orderRecommendations(deps.ai, answer.text, (u) => recordUsage(db, config.prices, { brandId: r.brand_id, runId: r.run_id, purpose: 'order', model: u.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens }));
    } catch {
      // Ordering is a refinement: without it, positions follow the order names appear in the answer.
    }
  }

  const brand = getBrand(db, r.brand_id)!;
  const entities: Entity[] = [
    { type: 'brand', id: brand.id, name: brand.name, aliases: brand.aliases, website: brand.website },
    ...getCompetitors(db, brand.id).map((c) => ({ type: 'competitor' as const, id: c.id, name: c.name, aliases: c.aliases, website: c.website })),
  ];
  const mentions = findMentions(answer.text, answer.citations, entities, ordered);

  tx(db, () => {
    const done = db
      .prepare("UPDATE results SET status = 'done', answer = ?, ordered_names = ?, completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'pending'")
      .run(answer.text, JSON.stringify(ordered), r.id);
    if (!done.changes) return;
    const cite = db.prepare('INSERT INTO citations (result_id, url, domain, title) VALUES (?, ?, ?, ?)');
    for (const c of answer.citations) {
      const domain = citationDomain(c);
      if (domain) cite.run(r.id, c.url, domain, c.title);
    }
    const men = db.prepare('INSERT INTO mentions (result_id, entity_type, entity_id, entity_name, position, matched) VALUES (?, ?, ?, ?, ?, ?)');
    for (const m of mentions) men.run(r.id, m.type, m.id, m.name, m.position, m.matched);
  });
  finishIfComplete(db, r.run_id);
}

/** Starts scheduled runs that are due. Called every minute. */
export function runDueSchedules(db: Db, config: Config): number[] {
  const due = db.prepare("SELECT id FROM brands WHERE schedule != 'off' AND next_run_at IS NOT NULL AND next_run_at <= ?").all(new Date().toISOString()) as { id: number }[];
  const started: number[] = [];
  for (const b of due) {
    try {
      started.push(startRun(db, config, b.id, 'schedule'));
    } catch (e) {
      // Try again at the next slot rather than every minute.
      db.prepare('UPDATE brands SET next_run_at = ? WHERE id = ?').run(nextRunAt(getBrand(db, b.id)!.schedule), b.id);
      console.error(`Scheduled run for brand ${b.id} not started: ${(e as Error).message}`);
    }
  }
  return started;
}

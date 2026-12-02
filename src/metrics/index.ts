import type { Db } from '../db/index.js';
import { domainOf } from '../analysis/mentions.js';
import { getBrand, getCompetitors } from '../brands/repo.js';

export type EngineStat = { engineId: string; kind: 'web' | 'knowledge'; answers: number; mentioned: number; visibility: number | null; avgPosition: number | null };
export type Overview = {
  run: { id: number; status: string; started_at: string; finished_at: string | null; note: string | null } | null;
  answers: number;
  failed: number;
  visibility: number | null;
  avgPosition: number | null;
  byEngine: EngineStat[];
  shareOfVoice: { type: 'brand' | 'competitor'; id: number; name: string; answers: number; share: number | null }[];
  topDomains: { domain: string; citations: number; isBrand: boolean }[];
  gaps: { questionText: string; engineId: string; competitors: string[] }[];
  trend: { runId: number; date: string; visibility: number | null }[];
  spend: { calls: number; costUsd: number; unknownCostCalls: number };
};

const pct = (a: number, b: number) => (b ? Math.round((1000 * a) / b) / 10 : null);

export function latestRunId(db: Db, brandId: number): number | null {
  const r = db.prepare("SELECT id FROM runs WHERE brand_id = ? AND status IN ('done', 'stopped') ORDER BY id DESC LIMIT 1").get(brandId) as { id: number } | undefined;
  return r?.id ?? null;
}

/** Everything the dashboard shows for one run (the latest finished one unless given). */
export function overview(db: Db, brandId: number, runId: number | null = latestRunId(db, brandId)): Overview {
  const brand = getBrand(db, brandId)!;
  const empty: Overview = { run: null, answers: 0, failed: 0, visibility: null, avgPosition: null, byEngine: [], shareOfVoice: [], topDomains: [], gaps: [], trend: trend(db, brandId), spend: { calls: 0, costUsd: 0, unknownCostCalls: 0 } };
  if (!runId) return empty;
  const run = db.prepare('SELECT id, status, started_at, finished_at, note FROM runs WHERE id = ? AND brand_id = ?').get(runId, brandId) as Overview['run'] | undefined;
  if (!run) return empty;

  const results = db.prepare('SELECT id, question_text, engine_id, engine_kind, status FROM results WHERE run_id = ?').all(runId) as { id: number; question_text: string; engine_id: string; engine_kind: 'web' | 'knowledge'; status: string }[];
  const done = results.filter((r) => r.status === 'done');
  const mentions = db
    .prepare('SELECT m.result_id, m.entity_type, m.entity_id, m.entity_name, m.position FROM mentions m JOIN results r ON r.id = m.result_id WHERE r.run_id = ?')
    .all(runId) as { result_id: number; entity_type: 'brand' | 'competitor'; entity_id: number; entity_name: string | null; position: number | null }[];
  const brandHits = new Map(mentions.filter((m) => m.entity_type === 'brand').map((m) => [m.result_id, m.position]));

  const positions = [...brandHits.values()].filter((p): p is number => p !== null);
  const engines = [...new Set(done.map((r) => r.engine_id))];
  const byEngine = engines.map((engineId) => {
    const rows = done.filter((r) => r.engine_id === engineId);
    const hit = rows.filter((r) => brandHits.has(r.id));
    const pos = hit.map((r) => brandHits.get(r.id)).filter((p): p is number => p != null);
    return {
      engineId,
      kind: rows[0]!.engine_kind,
      answers: rows.length,
      mentioned: hit.length,
      visibility: pct(hit.length, rows.length),
      avgPosition: pos.length ? Math.round((10 * pos.reduce((a, b) => a + b, 0)) / pos.length) / 10 : null,
    };
  });

  const competitors = getCompetitors(db, brandId);
  // A competitor's mentions must match its id and the name stored at the time, so a new competitor that
  // happens to reuse a deleted one's id does not inherit its history.
  const entityAnswers = (type: 'brand' | 'competitor', id: number, name: string) =>
    new Set(mentions.filter((m) => m.entity_type === type && m.entity_id === id && (type === 'brand' || m.entity_name === null || m.entity_name === name)).map((m) => m.result_id)).size;
  const shareOfVoice = [
    { type: 'brand' as const, id: brand.id, name: brand.name, answers: entityAnswers('brand', brand.id, brand.name) },
    ...competitors.map((c) => ({ type: 'competitor' as const, id: c.id, name: c.name, answers: entityAnswers('competitor', c.id, c.name) })),
  ]
    .map((e) => ({ ...e, share: pct(e.answers, done.length) }))
    .sort((a, b) => b.answers - a.answers);

  const brandDomain = domainOf(brand.website);
  const topDomains = (
    db
      .prepare('SELECT c.domain, count(*) AS n FROM citations c JOIN results r ON r.id = c.result_id WHERE r.run_id = ? GROUP BY c.domain ORDER BY n DESC LIMIT 15')
      .all(runId) as { domain: string; n: number }[]
  ).map((d) => ({ domain: d.domain, citations: d.n, isBrand: Boolean(brandDomain && (d.domain === brandDomain || d.domain.endsWith(`.${brandDomain}`))) }));

  const compName = new Map(competitors.map((c) => [c.id, c.name]));
  const gaps = done
    .filter((r) => !brandHits.has(r.id))
    .map((r) => ({
      questionText: r.question_text,
      engineId: r.engine_id,
      competitors: mentions.filter((m) => m.result_id === r.id && m.entity_type === 'competitor').map((m) => m.entity_name ?? compName.get(m.entity_id) ?? 'A competitor'),
    }))
    .filter((g) => g.competitors.length > 0);

  const spend = db
    .prepare("SELECT count(*) AS calls, coalesce(sum(cost_usd), 0) AS cost, sum(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unknown FROM ai_usage WHERE run_id = ?")
    .get(runId) as { calls: number; cost: number; unknown: number | null };

  return {
    run,
    answers: done.length,
    failed: results.filter((r) => r.status === 'failed' || r.status === 'skipped').length,
    visibility: pct(brandHits.size, done.length),
    avgPosition: positions.length ? Math.round((10 * positions.reduce((a, b) => a + b, 0)) / positions.length) / 10 : null,
    byEngine,
    shareOfVoice,
    topDomains,
    gaps,
    trend: trend(db, brandId),
    spend: { calls: spend.calls, costUsd: spend.cost, unknownCostCalls: spend.unknown ?? 0 },
  };
}

/** Visibility for the last 12 finished runs, oldest first. */
export function trend(db: Db, brandId: number): Overview['trend'] {
  const rows = db
    .prepare(
      `SELECT u.id, u.started_at,
              (SELECT count(*) FROM results r WHERE r.run_id = u.id AND r.status = 'done') AS answers,
              (SELECT count(DISTINCT m.result_id) FROM mentions m JOIN results r ON r.id = m.result_id WHERE r.run_id = u.id AND m.entity_type = 'brand') AS hits
       FROM runs u WHERE u.brand_id = ? AND u.status IN ('done', 'stopped') ORDER BY u.id DESC LIMIT 12`,
    )
    .all(brandId) as { id: number; started_at: string; answers: number; hits: number }[];
  return rows.reverse().map((r) => ({ runId: r.id, date: r.started_at, visibility: pct(r.hits, r.answers) }));
}

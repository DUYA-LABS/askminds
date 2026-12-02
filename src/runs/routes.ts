import { Hono } from 'hono';
import type { AppEnv } from '../app.js';
import { requireUser } from '../auth/middleware.js';
import { audit } from '../audit.js';
import { HttpError, idParam } from '../http.js';
import { toCsv } from '../csv.js';
import { getBrand } from '../brands/repo.js';
import { overview } from '../metrics/index.js';
import { recommend } from '../metrics/recommend.js';
import { checkSite, SiteCheckError, type SiteCheck } from '../sitecheck/index.js';
import { RunRefused, startRun, stopRun } from './index.js';

export const runRoutes = new Hono<AppEnv>();

function brandOr404(c: { var: AppEnv['Variables'] }, id: number) {
  const b = getBrand(c.var.deps.db, id);
  if (!b) throw new HttpError(404, 'Brand not found');
  return b;
}

function latestSiteCheck(db: AppEnv['Variables']['deps']['db'], brandId: number): (SiteCheck & { checked_at: string }) | null {
  const r = db.prepare('SELECT url, items, passed, total, checked_at FROM site_checks WHERE brand_id = ? ORDER BY id DESC LIMIT 1').get(brandId) as
    | { url: string; items: string; passed: number; total: number; checked_at: string }
    | undefined;
  return r ? { url: r.url, items: JSON.parse(r.items), passed: r.passed, total: r.total, checked_at: r.checked_at } : null;
}

// Runs and site checks spend money or make outbound requests, so only owners start them.
runRoutes.post('/brands/:id/runs', requireUser('owner'), (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  try {
    return c.json({ runId: startRun(c.var.deps.db, c.var.deps.config, b.id, 'manual', c.var.user.id) }, 201);
  } catch (e) {
    if (e instanceof RunRefused) throw new HttpError(409, e.message);
    throw e;
  }
});

/** Stops a run in progress; questions not yet asked are skipped. A way out of any stuck run. */
runRoutes.post('/runs/:id/stop', requireUser('owner'), (c) => {
  const { db } = c.var.deps;
  const run = db.prepare('SELECT id, brand_id, status FROM runs WHERE id = ?').get(idParam(c.req.param('id'))) as { id: number; brand_id: number; status: string } | undefined;
  if (!run) throw new HttpError(404, 'Run not found');
  if (run.status !== 'running') throw new HttpError(409, 'This run has already finished');
  stopRun(db, run.id, 'Stopped by a person');
  audit(db, c.var.user.id, 'run.stop', 'brand', run.brand_id, { runId: run.id });
  return c.json({ ok: true });
});

runRoutes.get('/brands/:id/runs', requireUser(), (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  const runs = c.var.deps.db
    .prepare(
      `SELECT u.id, u.status, u.trigger, u.note, u.started_at, u.finished_at,
              (SELECT count(*) FROM results r WHERE r.run_id = u.id) AS total,
              (SELECT count(*) FROM results r WHERE r.run_id = u.id AND r.status != 'pending') AS finished,
              (SELECT count(*) FROM results r WHERE r.run_id = u.id AND r.status = 'done') AS done,
              (SELECT count(*) FROM results r WHERE r.run_id = u.id AND r.status = 'failed') AS failed,
              (SELECT count(*) FROM results r WHERE r.run_id = u.id AND r.status = 'skipped') AS skipped
       FROM runs u WHERE u.brand_id = ? ORDER BY u.id DESC LIMIT 30`,
    )
    .all(b.id);
  return c.json({ runs });
});

/** Dashboard data: metrics for the chosen (or latest finished) run, recommendations and the latest site check. */
runRoutes.get('/brands/:id/overview', requireUser(), (c) => {
  const { db, config } = c.var.deps;
  const b = brandOr404(c, idParam(c.req.param('id')));
  const runParam = c.req.query('run');
  const o = overview(db, b.id, runParam ? idParam(runParam) : undefined);
  const site = latestSiteCheck(db, b.id);
  const label = (id: string) => config.engines.find((e) => e.id === id)?.label ?? id;
  const running = db.prepare("SELECT id FROM runs WHERE brand_id = ? AND status = 'running' ORDER BY id DESC LIMIT 1").get(b.id) as { id: number } | undefined;
  return c.json({ overview: o, recommendations: recommend(o, site, label), site, runningRunId: running?.id ?? null, engineLabels: Object.fromEntries(config.engines.map((e) => [e.id, e.label])) });
});

runRoutes.get('/runs/:id/results', requireUser(), (c) => {
  const { db } = c.var.deps;
  const runId = idParam(c.req.param('id'));
  const run = db.prepare('SELECT id, brand_id FROM runs WHERE id = ?').get(runId) as { id: number; brand_id: number } | undefined;
  if (!run) throw new HttpError(404, 'Run not found');
  const results = db
    .prepare('SELECT id, question_text, engine_id, engine_kind, status, error, completed_at FROM results WHERE run_id = ? ORDER BY question_id, engine_id')
    .all(runId) as { id: number }[];
  const mentions = db.prepare('SELECT m.result_id, m.entity_type, m.entity_id, m.position FROM mentions m JOIN results r ON r.id = m.result_id WHERE r.run_id = ?').all(runId) as { result_id: number }[];
  return c.json({ results: results.map((r) => ({ ...r, mentions: mentions.filter((m) => m.result_id === r.id) })) });
});

runRoutes.get('/results/:id', requireUser(), (c) => {
  const { db } = c.var.deps;
  const id = idParam(c.req.param('id'));
  const r = db.prepare('SELECT r.*, u.brand_id FROM results r JOIN runs u ON u.id = r.run_id WHERE r.id = ?').get(id) as Record<string, unknown> | undefined;
  if (!r) throw new HttpError(404, 'Result not found');
  return c.json({
    result: { ...r, ordered_names: JSON.parse(String(r.ordered_names)) },
    mentions: db.prepare('SELECT entity_type, entity_id, position, matched FROM mentions WHERE result_id = ?').all(id),
    citations: db.prepare('SELECT url, domain, title FROM citations WHERE result_id = ?').all(id),
  });
});

runRoutes.post('/brands/:id/site-check', requireUser('owner'), async (c) => {
  const { db, fetch: doFetch } = c.var.deps;
  const b = brandOr404(c, idParam(c.req.param('id')));
  if (!b.website) throw new HttpError(400, 'Add the brand’s website first');
  try {
    const s = await checkSite(b.website, { fetch: doFetch });
    db.prepare('INSERT INTO site_checks (brand_id, url, items, passed, total) VALUES (?, ?, ?, ?, ?)').run(b.id, s.url, JSON.stringify(s.items), s.passed, s.total);
    audit(db, c.var.user.id, 'site.check', 'brand', b.id, { passed: s.passed, total: s.total });
    return c.json({ site: latestSiteCheck(db, b.id) });
  } catch (e) {
    if (e instanceof SiteCheckError) throw new HttpError(422, e.message);
    throw e;
  }
});

/** One row per answer: question, assistant, whether the brand was named and where, competitors named, sources. */
runRoutes.get('/runs/:id/export.csv', requireUser(), (c) => {
  const { db, config } = c.var.deps;
  const runId = idParam(c.req.param('id'));
  const run = db.prepare('SELECT id, brand_id, started_at FROM runs WHERE id = ?').get(runId) as { id: number; brand_id: number; started_at: string } | undefined;
  if (!run) throw new HttpError(404, 'Run not found');
  const competitors = new Map((db.prepare('SELECT id, name FROM competitors WHERE brand_id = ?').all(run.brand_id) as { id: number; name: string }[]).map((x) => [x.id, x.name]));
  const results = db.prepare('SELECT id, question_text, engine_id, engine_kind, status, answer FROM results WHERE run_id = ? ORDER BY question_id, engine_id').all(runId) as { id: number; question_text: string; engine_id: string; engine_kind: string; status: string; answer: string | null }[];
  const rows = results.map((r) => {
    const m = db.prepare('SELECT entity_type, entity_id, position FROM mentions WHERE result_id = ?').all(r.id) as { entity_type: string; entity_id: number; position: number | null }[];
    const brand = m.find((x) => x.entity_type === 'brand');
    const cites = (db.prepare('SELECT domain FROM citations WHERE result_id = ?').all(r.id) as { domain: string }[]).map((x) => x.domain);
    return [
      r.question_text,
      config.engines.find((e) => e.id === r.engine_id)?.label ?? r.engine_id,
      r.engine_kind === 'web' ? 'live web search' : 'model knowledge',
      r.status,
      brand ? 'yes' : 'no',
      brand?.position ?? '',
      m.filter((x) => x.entity_type === 'competitor').map((x) => competitors.get(x.entity_id)).join('; '),
      [...new Set(cites)].join('; '),
      (r.answer ?? '').slice(0, 4000),
    ];
  });
  return c.body(toCsv([['question', 'assistant', 'type', 'status', 'brand_named', 'brand_position', 'competitors_named', 'sources', 'answer'], ...rows]), 200, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="askminds-run-${run.id}.csv"`,
  });
});

runRoutes.get('/status', requireUser(), (c) => {
  const { db, config, ai } = c.var.deps;
  const usage = db.prepare("SELECT count(*) AS calls, coalesce(sum(cost_usd), 0) AS cost FROM ai_usage WHERE at > ?").get(new Date(Date.now() - 30 * 86_400_000).toISOString()) as { calls: number; cost: number };
  return c.json({
    helperAi: ai ? { configured: true, model: config.ai?.textModel } : { configured: false },
    engines: config.engines.map((e) => ({ id: e.id, label: e.label, kind: e.kind })),
    limits: { maxCallsPerRun: config.maxCallsPerRun, maxCostPerRunUsd: config.maxCostPerRunUsd },
    pricedModels: Object.keys(config.prices),
    last30Days: { calls: usage.calls, estimatedCostUsd: usage.cost },
  });
});

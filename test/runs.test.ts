import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../src/db/index.js';
import { createBrand } from '../src/brands/repo.js';
import { askJob, startRun, runDueSchedules, RunRefused } from '../src/runs/index.js';
import { runOnce } from '../src/jobs/runner.js';
import { testConfig } from './helpers.js';
import type { Config, EngineConfig } from '../src/config.js';

const eng = (id: string, provider: EngineConfig['provider'] = 'openai-compatible'): EngineConfig => ({ id, kind: provider === 'openai-compatible' ? 'knowledge' : 'web', provider, label: id, model: id, baseUrl: `https://${id}.test/v1`, apiKey: 'k' });

let db: Db;
let config: Config;
let brandId: number;

function replyFetch(text: (url: string) => string | { status: number }) {
  return (async (url: string) => {
    const t = text(url);
    if (typeof t === 'object') return new Response('err', { status: t.status });
    return new Response(JSON.stringify({ choices: [{ message: { content: t } }], usage: { prompt_tokens: 10, completion_tokens: 20 } }), { status: 200 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  db = openDb(':memory:');
  config = testConfig({ engines: [eng('a'), eng('b')], prices: { a: { input: 1, output: 1 }, b: { input: 1, output: 1 } } });
  brandId = createBrand(db, { name: 'Kafeero Motors', aliases: ['Kafeero'], website: 'https://kafeero.example', engines: ['a', 'b'], schedule: 'off' });
  db.prepare("INSERT INTO competitors (brand_id, name, aliases) VALUES (?, 'Rival Rentals', '[]')").run(brandId);
  db.prepare("INSERT INTO questions (brand_id, text) VALUES (?, 'best car rental kampala'), (?, 'cheap 4x4 hire')").run(brandId, brandId);
});

const handlers = (fetchFn: typeof fetch) => ({ ask: async (p: Record<string, unknown>) => askJob({ db, config, ai: null, fetch: fetchFn, sleep: async () => {} }, Number(p.resultId)) });
async function drain(fetchFn: typeof fetch) {
  while (await runOnce(db, handlers(fetchFn))) {}
}

describe('runs', () => {
  it('asks every question of every assistant, records mentions, usage and finishes', async () => {
    const runId = startRun(db, config, brandId, 'manual');
    await drain(replyFetch((url) => (url.includes('a.test') ? 'Try Rival Rentals or Kafeero.' : 'Rival Rentals is best.')));
    expect(db.prepare('select status from runs where id=?').get(runId)).toMatchObject({ status: 'done' });
    expect((db.prepare("select count(*) n from results where run_id=? and status='done'").get(runId) as { n: number }).n).toBe(4);
    const brandMentions = (db.prepare("select count(*) n from mentions where entity_type='brand'").get() as { n: number }).n;
    expect(brandMentions).toBe(2);
    const usage = db.prepare("select count(*) n, sum(cost_usd) c from ai_usage where purpose='ask'").get() as { n: number; c: number };
    expect(usage.n).toBe(4);
    expect(usage.c).toBeCloseTo((4 * 30) / 1_000_000);
  });

  it('allows only one run per brand at a time', () => {
    startRun(db, config, brandId, 'manual');
    expect(() => startRun(db, config, brandId, 'manual')).toThrow(RunRefused);
  });

  it('refuses a run bigger than the call limit, or with nothing to ask', () => {
    expect(() => startRun(db, { ...config, maxCallsPerRun: 3 }, brandId, 'manual')).toThrow(/limit is 3/);
    db.prepare('update questions set active = 0').run();
    expect(() => startRun(db, config, brandId, 'manual')).toThrow(/question/);
  });

  it('stops the run when the spending limit is reached and skips the rest', async () => {
    config = { ...config, maxCostPerRunUsd: 0.00000001 };
    const runId = startRun(db, config, brandId, 'manual');
    await drain(replyFetch(() => 'Kafeero'));
    const run = db.prepare('select status, note from runs where id=?').get(runId) as { status: string; note: string };
    expect(run).toMatchObject({ status: 'stopped', note: expect.stringMatching(/spending limit/) });
    expect((db.prepare("select count(*) n from results where status='skipped'").get() as { n: number }).n).toBeGreaterThan(0);
  });

  it('marks a result failed on a rejected key and still finishes the run', async () => {
    const runId = startRun(db, config, brandId, 'manual');
    await drain(replyFetch((url) => (url.includes('b.test') ? { status: 401 } : 'Kafeero')));
    expect(db.prepare('select status from runs where id=?').get(runId)).toMatchObject({ status: 'done' });
    expect((db.prepare("select count(*) n from results where status='failed'").get() as { n: number }).n).toBe(2);
  });

  it('never asks the same result twice', async () => {
    let calls = 0;
    const f = replyFetch(() => { calls++; return 'x answer'; });
    startRun(db, config, brandId, 'manual');
    await drain(f);
    const id = (db.prepare('select id from results limit 1').get() as { id: number }).id;
    await askJob({ db, config, ai: null, fetch: f }, id);
    expect(calls).toBe(4);
  });

  it('starts due scheduled runs and moves the next slot forward', () => {
    db.prepare("update brands set schedule='daily', next_run_at=? where id=?").run(new Date(Date.now() - 1000).toISOString(), brandId);
    expect(runDueSchedules(db, config)).toHaveLength(1);
    const next = (db.prepare('select next_run_at from brands where id=?').get(brandId) as { next_run_at: string }).next_run_at;
    expect(Date.parse(next)).toBeGreaterThan(Date.now() + 23 * 3600_000);
  });
});

describe('review fixes', () => {
  it('an empty (but billed) answer is counted and never re-asked', async () => {
    let calls = 0;
    const empty = (async () => { calls++; return new Response(JSON.stringify({ choices: [{ message: { content: '  ' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }), { status: 200 }); }) as unknown as typeof fetch;
    startRun(db, config, brandId, 'manual');
    await drain(empty);
    expect(calls).toBe(4);
    expect((db.prepare("select count(*) n from results where status='failed'").get() as { n: number }).n).toBe(4);
    expect((db.prepare("select sum(tokens_in) t from ai_usage").get() as { t: number }).t).toBe(28);
  });

  it('a timeout is not retried (the provider may have billed it)', async () => {
    let calls = 0;
    const slow = (async () => { calls++; throw new DOMException('timeout', 'TimeoutError'); }) as unknown as typeof fetch;
    startRun(db, config, brandId, 'manual');
    await drain(slow);
    expect(calls).toBe(4);
  });

  it('refuses a run with a cost limit when a model has no price', () => {
    expect(() => startRun(db, { ...config, maxCostPerRunUsd: 1, prices: { a: { input: 1, output: 1 } } }, brandId, 'manual')).toThrow(/no price/);
  });

  it('removing a question keeps past results, and a stuck run can be stopped', async () => {
    const runId = startRun(db, config, brandId, 'manual');
    const q = (db.prepare('select id from questions limit 1').get() as { id: number }).id;
    db.prepare("update questions set deleted_at = 'x', active = 0 where id = ?").run(q);
    expect((db.prepare('select count(*) n from results where question_id = ?').get(q) as { n: number }).n).toBe(2);
    const { stopRun } = await import('../src/runs/index.js');
    stopRun(db, runId, 'Stopped by a person');
    expect(db.prepare('select status from runs where id = ?').get(runId)).toMatchObject({ status: 'stopped' });
  });

  it("a new competitor reusing a deleted one's id does not inherit its mentions", async () => {
    startRun(db, config, brandId, 'manual');
    await drain(replyFetch(() => 'Rival Rentals is best.'));
    const rival = db.prepare("select id from competitors where name = 'Rival Rentals'").get() as { id: number };
    db.prepare('delete from competitors where id = ?').run(rival.id);
    db.prepare("insert into competitors (id, brand_id, name, aliases) values (?, ?, 'Newcomer Cars', '[]')").run(rival.id, brandId);
    const { overview } = await import('../src/metrics/index.js');
    expect(overview(db, brandId).shareOfVoice.find((s) => s.name === 'Newcomer Cars')!.answers).toBe(0);
  });
});

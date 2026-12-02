import { describe, it, expect } from 'vitest';
import { testApp, testConfig, withOwner } from './helpers.js';
import { askJob } from '../src/runs/index.js';
import { runOnce } from '../src/jobs/runner.js';
import type { EngineConfig } from '../src/config.js';

const engine: EngineConfig = { id: 'knowledge:m', kind: 'knowledge', provider: 'openai-compatible', label: 'Model M (model knowledge)', model: 'm', baseUrl: 'https://m.test/v1', apiKey: 'k' };
const reply = (async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Popular picks: Rival Rentals, then Kafeero Motors.' } }] }), { status: 200 })) as unknown as typeof fetch;

async function setup() {
  const t = await withOwner(testApp({ config: testConfig({ engines: [engine] }) }));
  const { id } = await (await t.call('POST', '/api/brands', { name: 'Kafeero Motors', engines: ['knowledge:m'] })).json();
  await t.call('POST', `/api/brands/${id}/competitors`, { name: 'Rival Rentals' });
  await t.call('POST', `/api/brands/${id}/questions`, { texts: ['best car rental in kampala?'] });
  return { t, id };
}

describe('runs API', () => {
  it('runs, then shows the overview, the results, one answer and the CSV', async () => {
    const { t, id } = await setup();
    const { runId } = await (await t.call('POST', `/api/brands/${id}/runs`)).json();
    expect((await t.call('POST', `/api/brands/${id}/runs`)).status).toBe(409);
    while (await runOnce(t.db, { ask: async (p) => askJob({ db: t.db, config: t.deps.config, ai: null, fetch: reply }, Number(p.resultId)) })) {}
    const o = await (await t.call('GET', `/api/brands/${id}/overview`)).json();
    expect(o.overview).toMatchObject({ answers: 1, visibility: 100, avgPosition: null });
    expect(o.engineLabels['knowledge:m']).toContain('model knowledge');
    const results = await (await t.call('GET', `/api/runs/${runId}/results`)).json();
    const one = await (await t.call('GET', `/api/results/${results.results[0].id}`)).json();
    expect(one.result.answer).toContain('Kafeero');
    const csv = await (await t.call('GET', `/api/runs/${runId}/export.csv`)).text();
    expect(csv).toContain('model knowledge');
    expect(csv).toContain('yes,,Rival Rentals');
  });

  it('refuses a site check without a website, and checks are safe from private addresses', async () => {
    const { t, id } = await setup();
    expect((await t.call('POST', `/api/brands/${id}/site-check`)).status).toBe(400);
    await t.call('PATCH', `/api/brands/${id}`, { website: 'http://127.0.0.1:8080' });
    expect((await t.call('POST', `/api/brands/${id}/site-check`)).status).toBe(422);
  });

  it('reports status without keys', async () => {
    const { t } = await setup();
    const s = await (await t.call('GET', '/api/status')).text();
    expect(s).toContain('Model M');
    expect(s).not.toContain('"k"');
  });
});

describe('who may spend', () => {
  it('lets only owners start runs and site checks', async () => {
    const { t, id } = await setup();
    await t.call('POST', '/api/users', { email: 'm@example.com', name: 'M', password: 'member password 1', role: 'reviewer' });
    t.setCookie('');
    await t.call('POST', '/api/login', { email: 'm@example.com', password: 'member password 1' });
    expect((await t.call('POST', `/api/brands/${id}/runs`)).status).toBe(403);
    expect((await t.call('POST', `/api/brands/${id}/site-check`)).status).toBe(403);
    expect((await t.call('GET', `/api/brands/${id}/overview`)).status).toBe(200);
  });
});

import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db/index.js';
import { createBrand } from '../src/brands/repo.js';
import { overview } from '../src/metrics/index.js';
import { recommend } from '../src/metrics/recommend.js';
import { checkSite, robotsAllows, safeFetch, SiteCheckError } from '../src/sitecheck/index.js';

function seed() {
  const db = openDb(':memory:');
  const brandId = createBrand(db, { name: 'Kafeero Motors', aliases: [], website: 'https://kafeero.example', engines: ['a', 'b'], schedule: 'off' });
  const rival = Number(db.prepare("INSERT INTO competitors (brand_id, name, aliases) VALUES (?, 'Rival Rentals', '[]')").run(brandId).lastInsertRowid);
  const q = Number(db.prepare("INSERT INTO questions (brand_id, text) VALUES (?, 'best car rental kampala')").run(brandId).lastInsertRowid);
  const run = Number(db.prepare("INSERT INTO runs (brand_id, trigger, status) VALUES (?, 'manual', 'done')").run(brandId).lastInsertRowid);
  const res = (engine: string) => Number(db.prepare("INSERT INTO results (run_id, question_id, question_text, engine_id, engine_kind, status, answer) VALUES (?, ?, 'best car rental kampala', ?, 'web', 'done', 'x')").run(run, q, engine).lastInsertRowid);
  const r1 = res('a');
  const r2 = res('b');
  db.prepare("INSERT INTO mentions (result_id, entity_type, entity_id, position, matched) VALUES (?, 'brand', ?, 2, 'kafeero'), (?, 'competitor', ?, 1, 'rival'), (?, 'competitor', ?, 1, 'rival')").run(r1, brandId, r1, rival, r2, rival);
  db.prepare("INSERT INTO citations (result_id, url, domain) VALUES (?, 'https://tripadvisor.example/x', 'tripadvisor.example'), (?, 'https://kafeero.example', 'kafeero.example'), (?, 'https://tripadvisor.example/y', 'tripadvisor.example')").run(r1, r1, r2);
  return { db, brandId };
}

describe('overview', () => {
  it('computes visibility, position, share of voice, sources and gaps', () => {
    const { db, brandId } = seed();
    const o = overview(db, brandId);
    expect(o).toMatchObject({ answers: 2, visibility: 50, avgPosition: 2 });
    expect(o.byEngine.find((e) => e.engineId === 'b')).toMatchObject({ mentioned: 0, visibility: 0 });
    expect(o.shareOfVoice[0]).toMatchObject({ name: 'Rival Rentals', answers: 2, share: 100 });
    expect(o.topDomains).toEqual([{ domain: 'tripadvisor.example', citations: 2, isBrand: false }, { domain: 'kafeero.example', citations: 1, isBrand: true }]);
    expect(o.gaps).toEqual([{ questionText: 'best car rental kampala', engineId: 'b', competitors: ['Rival Rentals'] }]);
    expect(o.trend).toHaveLength(1);
  });

  it('is empty, not an error, before any run', () => {
    const db = openDb(':memory:');
    const id = createBrand(db, { name: 'New Co', aliases: [], engines: [], schedule: 'off' });
    expect(overview(db, id)).toMatchObject({ run: null, answers: 0, visibility: null });
  });

  it('recommends fixes from the data, most important first', () => {
    const { db, brandId } = seed();
    const recs = recommend(overview(db, brandId), null, (id) => `Engine ${id}`);
    expect(recs[0]!.priority).toBe('high');
    expect(recs.map((r) => r.title)).toEqual(expect.arrayContaining(['Engine b never named you', 'Rival Rentals is named more often than you', 'Get listed or mentioned on tripadvisor.example']));
  });
});

describe('robots.txt', () => {
  it('reads agent groups and the most specific rule', () => {
    const robots = 'User-agent: *\nDisallow: /admin\n\nUser-agent: GPTBot\nDisallow: /\n\nUser-agent: ClaudeBot\nUser-agent: PerplexityBot\nDisallow: /\nAllow: /\n';
    expect(robotsAllows(robots, 'GPTBot')).toBe(false);
    expect(robotsAllows(robots, 'ClaudeBot')).toBe(true);
    expect(robotsAllows(robots, 'OAI-SearchBot')).toBe(true);
    expect(robotsAllows('User-agent: *\nDisallow:\n', 'GPTBot')).toBe(true);
  });
});

const pages: Record<string, { status?: number; body?: string; location?: string }> = {
  'https://kafeero.example/': { body: '<html><head><title>Kafeero Motors – car rental in Kampala</title><meta name="description" content="Self-drive and chauffeur car rental in Kampala and Entebbe, with airport pickup, 4x4s and long-term hire."><script type="application/ld+json">{"@context":"https://schema.org","@type":"AutoRental","name":"Kafeero Motors"}</script></head><body><h2>Frequently asked questions</h2></body></html>' },
  'https://kafeero.example/robots.txt': { body: 'User-agent: GPTBot\nDisallow: /\nSitemap: https://kafeero.example/sitemap.xml' },
  'https://kafeero.example/llms.txt': { status: 404 },
  'https://kafeero.example/sitemap.xml': { body: '<urlset></urlset>' },
};
const fakeFetch = (async (u: URL | string) => {
  const p = pages[String(u)];
  if (!p) return new Response('nf', { status: 404 });
  return new Response(p.body ?? '', { status: p.status ?? (p.location ? 301 : 200), headers: p.location ? { location: p.location } : {} });
}) as unknown as typeof fetch;
const publicDns = async () => ['93.184.216.34'];

describe('site check', () => {
  it('reports what helps AI assistants, with fixes', async () => {
    const s = await checkSite('https://kafeero.example/', { fetch: fakeFetch, resolve: publicDns });
    const by = Object.fromEntries(s.items.map((i) => [i.id, i.passed]));
    expect(by).toEqual({ 'ai-crawlers': false, sitemap: true, 'llms-txt': false, 'schema-org': true, meta: true, faq: true, 'page-size': true });
    expect(s.items.find((i) => i.id === 'ai-crawlers')!.detail).toContain('GPTBot');
  });

  it('refuses private and local addresses, including after a redirect', async () => {
    await expect(safeFetch('http://127.0.0.1/', { fetch: fakeFetch })).rejects.toBeInstanceOf(SiteCheckError);
    await expect(safeFetch('http://internal.example/', { fetch: fakeFetch, resolve: async () => ['10.0.0.5'] })).rejects.toThrow(/private/);
    const redirecting = (async () => new Response('', { status: 302, headers: { location: 'http://169.254.169.254/latest' } })) as unknown as typeof fetch;
    await expect(safeFetch('https://kafeero.example/', { fetch: redirecting, resolve: publicDns })).rejects.toThrow(/private/);
    await expect(safeFetch('file:///etc/passwd')).rejects.toThrow(/http/);
  });

  it('stops after too many redirects', async () => {
    const loop = (async (u: URL) => new Response('', { status: 301, headers: { location: String(u) } })) as unknown as typeof fetch;
    await expect(safeFetch('https://kafeero.example/', { fetch: loop, resolve: publicDns })).rejects.toThrow(/redirects/);
  });
});

describe('private-address guard', () => {
  it('blocks every way of writing a private or special address', async () => {
    const { isPrivate } = await import('../src/sitecheck/index.js');
    for (const ip of ['127.0.0.1', '10.1.2.3', '100.64.1.1', '169.254.169.254', '192.168.1.1', '::1', '::', 'fe80::1', 'fc00::1', 'ff02::1',
      '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::a00:1', '2002:c0a8:101::1', '2001:db8::1', '2001::1']) {
      expect(isPrivate(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8']) expect(isPrivate(ip), ip).toBe(false);
  });

  it('refuses at connection time when DNS changes to a private address after the check (DNS rebinding)', async () => {
    // The pre-check is told the name is public; the real connection resolves "localhost" itself and refuses.
    await expect(safeFetch('http://localhost:8080/', { resolve: async () => ['93.184.216.34'] })).rejects.toThrow(/private/);
  });
});

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export type CheckItem = { id: string; label: string; passed: boolean; detail: string; fix?: string };
export type SiteCheck = { url: string; items: CheckItem[]; passed: number; total: number };

const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'ClaudeBot', 'Google-Extended'];
const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;

/** The site check refused an address (private network, bad URL) or could not reach it. */
export class SiteCheckError extends Error {}

function isPrivate(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivate(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80') || v6.startsWith('ff');
}

type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/**
 * Fetches a public page safely: http(s) only, no private or local addresses (checked on every redirect),
 * bounded time and size. Used only on the brand's own website.
 */
export async function safeFetch(url: string, deps: { fetch?: typeof fetch; resolve?: Resolver } = {}): Promise<{ status: number; body: string; finalUrl: string; bytes: number }> {
  const doFetch = deps.fetch ?? fetch;
  const resolve = deps.resolve ?? defaultResolver;
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      throw new SiteCheckError('That is not a valid web address');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new SiteCheckError('Only http and https addresses can be checked');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const ips = isIP(host) ? [host] : await resolve(host).catch(() => { throw new SiteCheckError(`Could not find ${host}`); });
    if (!ips.length || ips.some(isPrivate)) throw new SiteCheckError('That address points to a private or local network and will not be checked');

    const res = await doFetch(u, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'AskMinds site check (+https://github.com/DUYA-LABS/askminds)' } }).catch((e: Error) => {
      throw new SiteCheckError(`Could not reach ${host} (${e.name})`);
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      current = new URL(res.headers.get('location')!, u).toString();
      continue;
    }
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    if (reader) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > MAX_BYTES) {
          await reader.cancel();
          break;
        }
        chunks.push(value);
      }
    }
    return { status: res.status, body: Buffer.concat(chunks).toString('utf8'), finalUrl: u.toString(), bytes };
  }
  throw new SiteCheckError('Too many redirects');
}

/** Reads robots.txt rules and decides whether a crawler may fetch "/". Longest matching rule wins. */
export function robotsAllows(robots: string, agent: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && current) {
      lastWasAgent = false;
      if (key === 'disallow' && value === '') continue;
      current.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const pick = groups.find((g) => g.agents.includes(agent.toLowerCase())) ?? groups.find((g) => g.agents.includes('*'));
  if (!pick) return true;
  const matching = pick.rules.filter((r) => '/'.startsWith(r.path) || r.path === '/' || r.path === '/*');
  if (!matching.length) return true;
  matching.sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow));
  return matching[0]!.allow;
}

function jsonLdTypes(html: string): string[] {
  const types: string[] = [];
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const walk = (o: unknown): void => {
        if (Array.isArray(o)) o.forEach(walk);
        else if (o && typeof o === 'object') {
          const t = (o as Record<string, unknown>)['@type'];
          if (typeof t === 'string') types.push(t);
          if (Array.isArray(t)) types.push(...t.filter((x): x is string => typeof x === 'string'));
          Object.values(o).forEach(walk);
        }
      };
      walk(JSON.parse(m[1]!));
    } catch {
      // Broken JSON-LD counts as missing.
    }
  }
  return types;
}

const meta = (html: string, name: string) =>
  html.match(new RegExp(`<meta[^>]+(?:name|property)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i'))?.[1] ??
  html.match(new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:name|property)=["']${name}["']`, 'i'))?.[1] ??
  null;

/** Checks the brand's website for the things that help AI assistants find, read and trust it. */
export async function checkSite(website: string, deps: { fetch?: typeof fetch; resolve?: Resolver } = {}): Promise<SiteCheck> {
  const home = await safeFetch(website, deps);
  if (home.status >= 400) throw new SiteCheckError(`The homepage answered with HTTP ${home.status}`);
  const origin = new URL(home.finalUrl).origin;
  const html = home.body;
  const optional = async (path: string) => {
    try {
      const r = await safeFetch(`${origin}${path}`, deps);
      return r.status < 400 ? r.body : null;
    } catch {
      return null;
    }
  };
  const [robots, llms, sitemapDirect] = await Promise.all([optional('/robots.txt'), optional('/llms.txt'), optional('/sitemap.xml')]);
  const items: CheckItem[] = [];

  const blocked = robots ? AI_CRAWLERS.filter((a) => !robotsAllows(robots, a)) : [];
  items.push({
    id: 'ai-crawlers',
    label: 'AI assistants may read the site',
    passed: blocked.length === 0,
    detail: robots ? (blocked.length ? `robots.txt blocks ${blocked.join(', ')}` : 'robots.txt allows the main AI crawlers') : 'No robots.txt (everything is allowed)',
    fix: blocked.length ? `Remove the Disallow rules for ${blocked.join(', ')} in robots.txt, unless you mean to keep them out.` : undefined,
  });
  const sitemapInRobots = robots ? /^sitemap:/im.test(robots) : false;
  items.push({
    id: 'sitemap',
    label: 'Sitemap',
    passed: Boolean(sitemapDirect && /<urlset|<sitemapindex/i.test(sitemapDirect)) || sitemapInRobots,
    detail: sitemapDirect && /<urlset|<sitemapindex/i.test(sitemapDirect) ? 'sitemap.xml found' : sitemapInRobots ? 'Sitemap listed in robots.txt' : 'No sitemap found',
    fix: 'Publish sitemap.xml and list it in robots.txt, so crawlers find every page.',
  });
  items.push({
    id: 'llms-txt',
    label: 'llms.txt',
    passed: Boolean(llms && llms.trim().length > 20 && !/<html/i.test(llms)),
    detail: llms && !/<html/i.test(llms) ? 'llms.txt found' : 'No llms.txt',
    fix: 'Add /llms.txt: a short plain-text summary of who you are, what you offer, where, and links to key pages.',
  });
  const types = jsonLdTypes(html);
  const orgTypes = types.filter((t) => /Organization|LocalBusiness|Store|Restaurant|Corporation|ProfessionalService|AutoRental|AutoDealer/i.test(t));
  items.push({
    id: 'schema-org',
    label: 'Business details in structured data',
    passed: orgTypes.length > 0,
    detail: orgTypes.length ? `schema.org ${[...new Set(orgTypes)].join(', ')}` : types.length ? `Structured data present (${[...new Set(types)].slice(0, 4).join(', ')}) but no Organization or LocalBusiness` : 'No schema.org structured data',
    fix: 'Add schema.org Organization or LocalBusiness JSON-LD with name, address, phone, opening hours and links to your profiles.',
  });
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim() ?? '';
  const description = meta(html, 'description') ?? '';
  items.push({
    id: 'meta',
    label: 'Page title and description',
    passed: title.length >= 10 && description.length >= 50,
    detail: `Title: ${title ? `"${title.slice(0, 80)}"` : 'missing'} · Description: ${description ? `${description.length} characters` : 'missing'}`,
    fix: 'Give the homepage a clear title (what and where) and a 120–160 character description.',
  });
  const hasFaq = types.some((t) => /FAQPage/i.test(t)) || /<(h2|h3)[^>]*>[^<]*(faq|frequently asked|questions)/i.test(html);
  items.push({
    id: 'faq',
    label: 'Answers to common questions',
    passed: hasFaq,
    detail: hasFaq ? 'FAQ content found' : 'No FAQ section found',
    fix: 'Add an FAQ answering what customers ask assistants: prices, areas served, how to book, opening hours.',
  });
  const mb = home.bytes / 1_000_000;
  items.push({
    id: 'page-size',
    label: 'Homepage loads lightly',
    passed: home.bytes <= 1_500_000,
    detail: `${mb.toFixed(2)} MB of HTML${home.bytes > MAX_BYTES ? ' (stopped reading at 3 MB)' : ''}`,
    fix: 'Keep the homepage HTML small and readable without scripts, so crawlers see the content.',
  });

  return { url: home.finalUrl, items, passed: items.filter((i) => i.passed).length, total: items.length };
}

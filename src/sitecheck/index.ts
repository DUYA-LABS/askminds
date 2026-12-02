import { lookup } from 'node:dns/promises';
import { lookup as dnsLookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';

export type CheckItem = { id: string; label: string; passed: boolean; detail: string; fix?: string };
export type SiteCheck = { url: string; items: CheckItem[]; passed: number; total: number };

const AI_CRAWLERS = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'ClaudeBot', 'Google-Extended'];
const MAX_BYTES = 3_000_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 4;

/** The site check refused an address (private network, bad URL) or could not reach it. */
export class SiteCheckError extends Error {}

// IPv4 ranges that are not the public internet.
const BLOCKED_V4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOCKED_V4.addSubnet(net, bits, 'ipv4');

// IPv6: only global unicast (2000::/3) is allowed, minus documentation and tunnelling ranges.
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');
const BLOCKED_V6 = new BlockList();
for (const [net, bits] of [['2001:db8::', 32], ['2001::', 32], ['2002::', 16], ['3fff::', 20]] as const) BLOCKED_V6.addSubnet(net, bits, 'ipv6');

/** Expands an IPv6 address to its 8 groups as numbers. */
function v6Groups(ip: string): number[] {
  let s = ip.toLowerCase().split('%')[0]!;
  const v4 = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const [a, b, c, d] = v4[1]!.split('.').map(Number) as [number, number, number, number];
    s = s.slice(0, -v4[1]!.length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.split('::');
  const left = head ? head.split(':') : [];
  const right = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const groups = tail !== undefined ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return groups.map((g) => parseInt(g, 16));
}
const v4From = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True when an address is not on the public internet, including IPv4 hidden inside IPv6 forms. */
export function isPrivate(ip: string): boolean {
  const kind = isIP(ip.split('%')[0]!);
  if (kind === 4) return BLOCKED_V4.check(ip, 'ipv4');
  if (kind !== 6) return true;
  const g = v6Groups(ip);
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): judge the IPv4 inside.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return g[6] === 0 && g[7]! <= 1 ? true : isPrivate(v4From(g[6]!, g[7]!));
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPrivate(v4From(g[6]!, g[7]!));
  const normal = g.map((x) => x.toString(16)).join(':');
  return !GLOBAL_V6.check(normal, 'ipv6') || BLOCKED_V6.check(normal, 'ipv6');
}

type Resolver = (host: string) => Promise<string[]>;
const defaultResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

/**
 * The real connection resolves the name itself and refuses private addresses at that moment, so a site
 * cannot pass the check and then switch its DNS to an internal address before the request (DNS rebinding).
 */
const guardedAgent = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      dnsLookup(hostname, { all: true }, (err, addresses) => {
        if (err) return callback(err, '', 0);
        const list = addresses as { address: string; family: number }[];
        const bad = list.find((a) => isPrivate(a.address));
        if (!list.length || bad) return callback(new SiteCheckError('That address points to a private or local network and will not be checked'), '', 0);
        if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
        callback(null, list[0]!.address, list[0]!.family);
      });
    },
  },
});
const guardedFetch = ((url: URL | string, init?: RequestInit) => undiciFetch(url, { ...(init as object), dispatcher: guardedAgent } as Parameters<typeof undiciFetch>[1])) as unknown as typeof fetch;

/**
 * Fetches a public page safely: http(s) only, no private or local addresses (checked on every redirect),
 * bounded time and size. Used only on the brand's own website.
 */
export async function safeFetch(url: string, deps: { fetch?: typeof fetch; resolve?: Resolver } = {}): Promise<{ status: number; body: string; finalUrl: string; bytes: number }> {
  // Real requests go through the guarded connection; tests pass their own fetch and resolver.
  const doFetch = deps.fetch ?? guardedFetch;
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
      const cause = (e as { cause?: unknown }).cause;
      if (cause instanceof SiteCheckError) throw cause;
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

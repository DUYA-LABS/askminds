import { z } from 'zod';
import type { AiClient, AiUsage } from '../ai/index.js';
import type { Citation } from '../engines/index.js';

export type Entity = { type: 'brand' | 'competitor'; id: number; name: string; aliases: string[]; website: string | null };
export type Mention = { type: 'brand' | 'competitor'; id: number; name: string; matched: string; position: number | null };

/** Lower-case, accents removed, curly quotes straightened: so "Café O’Neil" matches "cafe o'neil".
 * Keeps one character per input character, so positions in the result map back to the original text. */
export function normalise(s: string): string {
  return [...s].map((ch) => ch.normalize('NFKD').replace(/[̀-ͯ]/g, '') || ch).join('').replace(/[‘’‛]/g, "'").toLowerCase();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Platforms many businesses use as their "website". Being cited there says nothing about which business
// it was unless the exact page matches.
const SHARED_HOSTS = [
  'facebook.com', 'fb.com', 'instagram.com', 'linkedin.com', 'x.com', 'twitter.com', 'tiktok.com', 'youtube.com',
  'google.com', 'goo.gl', 'g.page', 'maps.app.goo.gl', 'linktr.ee', 'tripadvisor.com', 'yelp.com', 'wa.me', 'whatsapp.com',
  'sites.google.com', 'wixsite.com', 'blogspot.com', 'wordpress.com', 'medium.com', 'github.com', 'github.io',
];

/** The identity of a website for matching: its domain when the site is the business's own, or the exact
 * page (host + path) when it lives on a shared platform such as a Facebook page. */
export function siteKey(website: string | null): { domain: string | null; page: string | null } {
  if (!website) return { domain: null, page: null };
  try {
    const u = new URL(website);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '').toLowerCase();
    const shared = SHARED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
    if (shared || path) return { domain: null, page: `${host}${path}` };
    return { domain: host, page: null };
  } catch {
    return { domain: null, page: null };
  }
}

/** Kept for callers that only need a plain domain (own website only). */
export const domainOf = (website: string | null) => siteKey(website).domain;

/** The words that identify an entity in text: its name, aliases and own domain, each at least 3 characters. */
export function termsFor(e: Entity): string[] {
  const terms = [e.name, ...e.aliases, siteKey(e.website).domain ?? ''].map((t) => normalise(t.trim())).filter((t) => t.length >= 3);
  return [...new Set(terms)];
}

/** Every place a term appears as a whole word (not inside another word). */
function findAll(haystack: string, term: string): number[] {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, 'gu');
  return [...haystack.matchAll(re)].map((m) => m.index);
}

export function findTerm(haystack: string, term: string): number {
  return findAll(haystack, term)[0] ?? -1;
}

const pageOf = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '').toLowerCase()}`;
  } catch {
    return null;
  }
};

/**
 * Which tracked businesses the answer really mentions.
 * - In the text: whole-word matches of a name, alias or own domain. When names overlap ("Hilton" inside
 *   "Hilton Garden Inn"), the longest match wins and the shorter one does not count there.
 * - In the sources: a citation on the business's own domain, or on its exact page for shared platforms.
 * Position is the place in the AI's ordering of every business the answer recommends. Without that ordering
 * there is no position (null), so positions never mix two different scales.
 */
export function findMentions(text: string, citations: Citation[], entities: Entity[], orderedNames: string[] = []): Mention[] {
  const body = normalise(text);
  const spans: { start: number; end: number; entity: Entity; term: string }[] = [];
  for (const e of entities) for (const t of termsFor(e)) for (const i of findAll(body, t)) spans.push({ start: i, end: i + t.length, entity: e, term: t });
  spans.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const taken: typeof spans = [];
  for (const s of spans) if (!taken.some((t) => s.start < t.end && t.start < s.end)) taken.push(s);

  const matched = new Map<Entity, string>();
  for (const s of taken.sort((a, b) => a.start - b.start)) if (!matched.has(s.entity)) matched.set(s.entity, s.term);

  const citedPages = citations.map((c) => pageOf(c.url)).filter((p): p is string => Boolean(p));
  for (const e of entities) {
    if (matched.has(e)) continue;
    const { domain, page } = siteKey(e.website);
    const hit = citedPages.find((p) => {
      const host = p.split('/')[0]!;
      if (domain) return host === domain || host.endsWith(`.${domain}`);
      return page ? p === page || p.startsWith(`${page}/`) : false;
    });
    if (hit) matched.set(e, domain ?? page!);
  }

  // Each ordered name belongs to the tracked business whose longest term it contains.
  const positionOf = new Map<Entity, number>();
  orderedNames.map(normalise).forEach((n, i) => {
    let best: { e: Entity; len: number } | null = null;
    for (const e of entities) for (const t of termsFor(e)) if (findTerm(n, t) >= 0 && (!best || t.length > best.len)) best = { e, len: t.length };
    if (best && !positionOf.has(best.e)) positionOf.set(best.e, i + 1);
  });

  return [...matched.entries()].map(([e, term]) => ({ type: e.type, id: e.id, name: e.name, matched: term, position: positionOf.get(e) ?? null }));
}

const Ordered = z.object({ businesses: z.array(z.string().trim().min(1).max(150)).max(25) });

/**
 * Asks the helper AI to list the businesses the answer recommends, in the order given. Names that do not
 * appear in the answer are dropped, so the AI cannot add anyone.
 */
export async function orderRecommendations(ai: AiClient, answer: string, onUsage?: (u: AiUsage) => void): Promise<string[]> {
  const out = await ai.json({
    system: 'You read an AI assistant\'s answer and list the businesses, brands, products or services it recommends or names, in the order they appear as recommendations. Copy each name exactly as written. Do not add any name that is not in the answer.',
    text: answer.slice(0, 12_000),
    schema: Ordered,
    schemaName: 'Recommendations',
    onUsage,
  });
  const body = normalise(answer);
  return out.businesses.filter((n) => findTerm(body, normalise(n)) >= 0 || body.includes(normalise(n)));
}

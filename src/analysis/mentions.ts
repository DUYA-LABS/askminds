import { z } from 'zod';
import type { AiClient, AiUsage } from '../ai/index.js';
import { citationDomain, type Citation } from '../engines/index.js';

export type Entity = { type: 'brand' | 'competitor'; id: number; name: string; aliases: string[]; website: string | null };
export type Mention = { type: 'brand' | 'competitor'; id: number; matched: string; position: number | null };

/** Lower-case, accents removed, curly quotes straightened: so "Café O’Neil" matches "cafe o'neil". */
export function normalise(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[‘’‛]/g, "'")
    .toLowerCase();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function domainOf(website: string | null): string | null {
  if (!website) return null;
  try {
    return new URL(website).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** The words that identify an entity: its name, aliases and website domain, each at least 3 characters. */
export function termsFor(e: Entity): string[] {
  const terms = [e.name, ...e.aliases, domainOf(e.website) ?? ''].map((t) => normalise(t.trim())).filter((t) => t.length >= 3);
  return [...new Set(terms)];
}

/** First place a term appears as a whole word (not inside another word), or -1. */
export function findTerm(haystack: string, term: string): number {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(term)}(?![\\p{L}\\p{N}])`, 'u');
  return re.exec(haystack)?.index ?? -1;
}

/**
 * Which tracked businesses the answer really mentions. A business counts only if one of its terms is in the
 * answer text, or its domain is among the cited sources. Position comes from the AI's ordering of the
 * recommendations when available (its names are checked against the text too), else from text order.
 */
export function findMentions(text: string, citations: Citation[], entities: Entity[], orderedNames: string[] = []): Mention[] {
  const body = normalise(text);
  const citedDomains = new Set(citations.map(citationDomain).filter((d): d is string => Boolean(d)));
  const ordered = orderedNames.map(normalise);

  const found: { e: Entity; matched: string; index: number }[] = [];
  for (const e of entities) {
    let best: { matched: string; index: number } | null = null;
    for (const t of termsFor(e)) {
      const i = findTerm(body, t);
      if (i >= 0 && (!best || i < best.index)) best = { matched: t, index: i };
    }
    const domain = domainOf(e.website);
    if (!best && domain && [...citedDomains].some((d) => d === domain || d.endsWith(`.${domain}`))) best = { matched: domain, index: Number.MAX_SAFE_INTEGER };
    if (best) found.push({ e, ...best });
  }

  const byText = [...found].sort((a, b) => a.index - b.index);
  return found.map(({ e, matched, index }) => {
    let position: number | null = null;
    if (ordered.length) {
      const terms = termsFor(e);
      const i = ordered.findIndex((n) => terms.some((t) => findTerm(n, t) >= 0 || findTerm(t, n) >= 0));
      if (i >= 0) position = i + 1;
    }
    if (position === null && index !== Number.MAX_SAFE_INTEGER) position = byText.findIndex((f) => f.e === e) + 1;
    return { type: e.type, id: e.id, matched, position };
  });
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

import { z } from 'zod';
import type { Db } from '../db/index.js';

export type Brand = {
  id: number;
  name: string;
  aliases: string[];
  website: string | null;
  market: string | null;
  description: string | null;
  engines: string[];
  schedule: 'off' | 'daily' | 'weekly';
  next_run_at: string | null;
  created_at: string;
};
export type Competitor = { id: number; brand_id: number; name: string; aliases: string[]; website: string | null };
export type Question = { id: number; brand_id: number; text: string; active: number };

// Very short aliases ("AB") match inside too many words to be trustworthy.
const alias = z.string().trim().min(3, 'Each alias needs at least 3 characters').max(100);
const website = z
  .string()
  .trim()
  .max(300)
  .transform((v) => (v && !/^https?:\/\//i.test(v) ? `https://${v}` : v))
  .pipe(z.union([z.literal(''), z.url({ protocol: /^https?$/ })]))
  .transform((v) => v || null);

export const BrandInput = z.object({
  name: z.string().trim().min(2).max(100),
  aliases: z.array(alias).max(10).default([]),
  website: website.optional().nullable(),
  market: z.string().trim().max(100).optional().nullable(),
  description: z.string().trim().max(1000).optional().nullable(),
  engines: z.array(z.string().max(200)).max(20).default([]),
  schedule: z.enum(['off', 'daily', 'weekly']).default('off'),
});
export const CompetitorInput = z.object({
  name: z.string().trim().min(2).max(100),
  aliases: z.array(alias).max(10).default([]),
  website: website.optional().nullable(),
});
export const QUESTION_LIMIT = 50;
export const QuestionText = z.string().trim().min(5, 'A question needs at least 5 characters').max(300);

const parseBrand = (r: Record<string, unknown>): Brand => ({ ...(r as Brand), aliases: JSON.parse(String(r.aliases)), engines: JSON.parse(String(r.engines)) });
const parseCompetitor = (r: Record<string, unknown>): Competitor => ({ ...(r as Competitor), aliases: JSON.parse(String(r.aliases)) });

export function getBrand(db: Db, id: number): Brand | null {
  const r = db.prepare('SELECT * FROM brands WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return r ? parseBrand({ ...r }) : null;
}
export function listBrands(db: Db): Brand[] {
  return (db.prepare('SELECT * FROM brands ORDER BY name').all() as Record<string, unknown>[]).map((r) => parseBrand({ ...r }));
}
export function getCompetitors(db: Db, brandId: number): Competitor[] {
  return (db.prepare('SELECT * FROM competitors WHERE brand_id = ? ORDER BY name').all(brandId) as Record<string, unknown>[]).map((r) => parseCompetitor({ ...r }));
}
export function getQuestions(db: Db, brandId: number, onlyActive = false): Question[] {
  return (db.prepare(`SELECT id, brand_id, text, active FROM questions WHERE brand_id = ? AND deleted_at IS NULL ${onlyActive ? 'AND active = 1' : ''} ORDER BY id`).all(brandId) as Question[]).map((r) => ({ ...r }));
}

/** First run time for a schedule, counted from now. */
export function nextRunAt(schedule: Brand['schedule'], from = new Date()): string | null {
  if (schedule === 'off') return null;
  return new Date(from.getTime() + (schedule === 'daily' ? 1 : 7) * 86_400_000).toISOString();
}

export function createBrand(db: Db, input: z.infer<typeof BrandInput>): number {
  const r = db
    .prepare('INSERT INTO brands (name, aliases, website, market, description, engines, schedule, next_run_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(input.name, JSON.stringify(input.aliases), input.website ?? null, input.market ?? null, input.description ?? null, JSON.stringify(input.engines), input.schedule, nextRunAt(input.schedule));
  return Number(r.lastInsertRowid);
}

export function updateBrand(db: Db, id: number, input: Partial<z.infer<typeof BrandInput>>): void {
  const b = getBrand(db, id);
  if (!b) return;
  const schedule = input.schedule ?? b.schedule;
  db.prepare('UPDATE brands SET name = ?, aliases = ?, website = ?, market = ?, description = ?, engines = ?, schedule = ?, next_run_at = ? WHERE id = ?').run(
    input.name ?? b.name,
    JSON.stringify(input.aliases ?? b.aliases),
    input.website !== undefined ? input.website : b.website,
    input.market !== undefined ? input.market : b.market,
    input.description !== undefined ? input.description : b.description,
    JSON.stringify(input.engines ?? b.engines),
    schedule,
    schedule === b.schedule ? b.next_run_at : nextRunAt(schedule),
    id,
  );
}

import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../app.js';
import { requireUser } from '../auth/middleware.js';
import { audit } from '../audit.js';
import { body, HttpError, idParam } from '../http.js';
import { recordUsage } from '../usage.js';
import { trend } from '../metrics/index.js';
import {
  BrandInput, CompetitorInput, QUESTION_LIMIT, QuestionText,
  createBrand, getBrand, getCompetitors, getQuestions, listBrands, updateBrand,
} from './repo.js';

export const brandRoutes = new Hono<AppEnv>();

function knownEngines(c: { var: AppEnv['Variables'] }, ids: string[]): string[] {
  const valid = new Set(c.var.deps.config.engines.map((e) => e.id));
  const unknown = ids.filter((id) => !valid.has(id));
  if (unknown.length) throw new HttpError(400, `Unknown AI assistant(s): ${unknown.join(', ')}. Set them up in .env first.`);
  return ids;
}

function brandOr404(c: { var: AppEnv['Variables'] }, id: number) {
  const b = getBrand(c.var.deps.db, id);
  if (!b) throw new HttpError(404, 'Brand not found');
  return b;
}

/** The assistants this install can ask. Never includes keys. */
brandRoutes.get('/engines', requireUser(), (c) =>
  c.json({ engines: c.var.deps.config.engines.map((e) => ({ id: e.id, label: e.label, kind: e.kind, model: e.model, provider: e.provider })), helperAi: Boolean(c.var.deps.ai) }),
);

brandRoutes.get('/brands', requireUser(), (c) => {
  const { db } = c.var.deps;
  // Each brand with its latest finished run's visibility, for the brands list.
  const brands = listBrands(db).map((b) => {
    const t = trend(db, b.id);
    const last = t[t.length - 1];
    const running = Boolean(db.prepare("SELECT 1 FROM runs WHERE brand_id = ? AND status = 'running'").get(b.id));
    return { ...b, visibility: last?.visibility ?? null, lastRunAt: last?.date ?? null, previousVisibility: t[t.length - 2]?.visibility ?? null, running };
  });
  return c.json({ brands });
});

brandRoutes.post('/brands', requireUser('owner'), async (c) => {
  const input = await body(c, BrandInput);
  knownEngines(c, input.engines);
  const id = createBrand(c.var.deps.db, input);
  audit(c.var.deps.db, c.var.user.id, 'brand.create', 'brand', id, { name: input.name });
  return c.json({ id }, 201);
});

brandRoutes.get('/brands/:id', requireUser(), (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  return c.json({ brand: b, competitors: getCompetitors(c.var.deps.db, b.id), questions: getQuestions(c.var.deps.db, b.id) });
});

brandRoutes.patch('/brands/:id', requireUser('owner'), async (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  const input = await body(c, BrandInput.partial());
  if (input.engines) knownEngines(c, input.engines);
  updateBrand(c.var.deps.db, b.id, input);
  audit(c.var.deps.db, c.var.user.id, 'brand.update', 'brand', b.id, input);
  return c.json({ brand: getBrand(c.var.deps.db, b.id) });
});

brandRoutes.delete('/brands/:id', requireUser('owner'), (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  c.var.deps.db.prepare('DELETE FROM brands WHERE id = ?').run(b.id);
  audit(c.var.deps.db, c.var.user.id, 'brand.delete', 'brand', b.id, { name: b.name });
  return c.json({ ok: true });
});

brandRoutes.post('/brands/:id/competitors', requireUser('owner'), async (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  const input = await body(c, CompetitorInput);
  if (getCompetitors(c.var.deps.db, b.id).length >= 20) throw new HttpError(409, 'A brand can track up to 20 competitors');
  const r = c.var.deps.db.prepare('INSERT INTO competitors (brand_id, name, aliases, website) VALUES (?, ?, ?, ?)').run(b.id, input.name, JSON.stringify(input.aliases), input.website ?? null);
  audit(c.var.deps.db, c.var.user.id, 'competitor.create', 'brand', b.id, { name: input.name });
  return c.json({ id: Number(r.lastInsertRowid) }, 201);
});

brandRoutes.delete('/brands/:id/competitors/:cid', requireUser('owner'), (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  const r = c.var.deps.db.prepare('DELETE FROM competitors WHERE id = ? AND brand_id = ?').run(idParam(c.req.param('cid')), b.id);
  if (!r.changes) throw new HttpError(404, 'Competitor not found');
  return c.json({ ok: true });
});

brandRoutes.post('/brands/:id/questions', requireUser('owner'), async (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  const { texts } = await body(c, z.object({ texts: z.array(QuestionText).min(1).max(QUESTION_LIMIT) }));
  const existing = getQuestions(c.var.deps.db, b.id);
  const seen = new Set(existing.map((q) => q.text.toLowerCase()));
  // Skip questions already there or repeated in this request, ignoring capitalisation.
  const fresh = texts.filter((t) => { const k = t.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  if (existing.filter((q) => q.active).length + fresh.length > QUESTION_LIMIT) throw new HttpError(409, `A brand can have up to ${QUESTION_LIMIT} active questions`);
  const ins = c.var.deps.db.prepare('INSERT INTO questions (brand_id, text) VALUES (?, ?)');
  for (const t of fresh) ins.run(b.id, t);
  return c.json({ added: fresh.length, questions: getQuestions(c.var.deps.db, b.id) }, 201);
});

brandRoutes.patch('/brands/:id/questions/:qid', requireUser('owner'), async (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  const input = await body(c, z.object({ text: QuestionText.optional(), active: z.boolean().optional() }));
  const q = getQuestions(c.var.deps.db, b.id).find((x) => x.id === idParam(c.req.param('qid')));
  if (!q) throw new HttpError(404, 'Question not found');
  c.var.deps.db.prepare('UPDATE questions SET text = ?, active = ? WHERE id = ?').run(input.text ?? q.text, input.active === undefined ? q.active : input.active ? 1 : 0, q.id);
  return c.json({ questions: getQuestions(c.var.deps.db, b.id) });
});

brandRoutes.delete('/brands/:id/questions/:qid', requireUser('owner'), (c) => {
  const b = brandOr404(c, idParam(c.req.param('id')));
  // Hidden rather than deleted: answers already collected for it stay in past runs.
  const r = c.var.deps.db
    .prepare("UPDATE questions SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), active = 0 WHERE id = ? AND brand_id = ? AND deleted_at IS NULL")
    .run(idParam(c.req.param('qid')), b.id);
  if (!r.changes) throw new HttpError(404, 'Question not found');
  return c.json({ ok: true });
});

const Suggestions = z.object({ questions: z.array(z.string().trim().min(5).max(300)).min(1).max(15) });

/** AI drafts the questions this brand's customers would ask an assistant. Nothing is saved until a person picks. */
brandRoutes.post('/brands/:id/questions/suggest', requireUser('owner'), async (c) => {
  const { db, ai, config } = c.var.deps;
  const b = brandOr404(c, idParam(c.req.param('id')));
  if (!ai) throw new HttpError(400, 'Set up a helper AI (AI_PROVIDER, AI_TEXT_MODEL) in .env to get question ideas');
  const competitors = getCompetitors(db, b.id).map((x) => x.name);
  try {
    const out = await ai.json({
      system: `You write the questions real customers type into AI assistants like ChatGPT when they are looking for a business like this one.
Write 10 varied, natural questions: "best ..." and "where can I ..." searches, comparisons, price and trust questions, local questions if a market is given.
Never include the brand's own name; customers asking these questions do not know it yet.`,
      text: `Business: ${b.name}\nWhat it does: ${b.description ?? '(not given)'}\nMarket or location: ${b.market ?? '(not given)'}\nWebsite: ${b.website ?? '(none)'}\nCompetitors: ${competitors.join(', ') || '(none listed)'}`,
      schema: Suggestions,
      schemaName: 'Suggestions',
      onUsage: (u) => recordUsage(db, config.prices, { brandId: b.id, runId: null, purpose: 'suggest', model: u.model, inputTokens: u.inputTokens, outputTokens: u.outputTokens }),
    });
    const name = b.name.toLowerCase();
    return c.json({ questions: out.questions.filter((q) => !q.toLowerCase().includes(name)) });
  } catch (e) {
    throw new HttpError(502, `The helper AI could not suggest questions: ${(e as Error).message}`);
  }
});

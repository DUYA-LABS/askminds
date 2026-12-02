import { describe, it, expect } from 'vitest';
import { loadConfig } from '../src/config.js';
import { testApp, testConfig, withOwner } from './helpers.js';
import type { AiClient, AiRequest } from '../src/ai/index.js';

const base = { SECRET_KEY: 'a'.repeat(64) };

describe('config', () => {
  it('builds engines only for the keys provided, and never needs a web key', () => {
    expect(loadConfig(base).engines).toEqual([]);
    const c = loadConfig({ ...base, PERPLEXITY_API_KEY: 'p', KNOWLEDGE_BASE_URL: 'https://integrate.api.nvidia.com/v1', KNOWLEDGE_API_KEY: 'n', KNOWLEDGE_MODELS: 'a/one, b/two' });
    expect(c.engines.map((e) => [e.id, e.kind])).toEqual([['perplexity:sonar', 'web'], ['knowledge:a/one', 'knowledge'], ['knowledge:b/two', 'knowledge']]);
  });

  it("never sends the helper AI's key to a different host", () => {
    const c = loadConfig({ ...base, AI_PROVIDER: 'openai', AI_BASE_URL: 'https://api.openai.com/v1', AI_API_KEY: 'sk-openai', AI_TEXT_MODEL: 'm', KNOWLEDGE_BASE_URL: 'https://integrate.api.nvidia.com/v1', KNOWLEDGE_MODELS: 'x' });
    expect(c.engines[0]!.apiKey).toBe('');
    const same = loadConfig({ ...base, AI_PROVIDER: 'openai', AI_BASE_URL: 'https://integrate.api.nvidia.com/v1', AI_API_KEY: 'nv', AI_TEXT_MODEL: 'm', KNOWLEDGE_MODELS: 'x' });
    expect(same.engines[0]!.apiKey).toBe('nv');
  });

  it('requires a model name for engines that have no safe default', () => {
    expect(() => loadConfig({ ...base, OPENAI_API_KEY: 'k' })).toThrow(/OPENAI_SEARCH_MODEL/);
    expect(() => loadConfig({ ...base, GEMINI_API_KEY: 'k' })).toThrow(/GEMINI_MODEL/);
  });

  it('parses a price table and rejects a malformed one', () => {
    expect(loadConfig({ ...base, AI_PRICES: '{"m":{"input":1,"output":2}}' }).prices).toEqual({ m: { input: 1, output: 2 } });
    expect(() => loadConfig({ ...base, AI_PRICES: '{oops' })).toThrow(/AI_PRICES/);
  });
});

const engines = loadConfig({ ...base, KNOWLEDGE_BASE_URL: 'https://x.test/v1', KNOWLEDGE_MODELS: 'm1' }).engines;

describe('brands API', () => {
  it('creates a brand with competitors and questions, and lists it', async () => {
    const t = await withOwner(testApp({ config: testConfig({ engines }) }));
    const { id } = await (await t.call('POST', '/api/brands', { name: 'Kafeero Motors', aliases: ['Kafeero'], website: 'kafeero.example', market: 'Kampala, Uganda', engines: ['knowledge:m1'] })).json();
    expect((await t.call('POST', `/api/brands/${id}/competitors`, { name: 'Rival Rentals', aliases: ['Rival'] })).status).toBe(201);
    const q = await (await t.call('POST', `/api/brands/${id}/questions`, { texts: ['Best car rental in Kampala?', 'best car rental in kampala?', 'Cheap 4x4 hire Entebbe airport'] })).json();
    expect(q.added).toBe(2);
    const detail = await (await t.call('GET', `/api/brands/${id}`)).json();
    expect(detail.brand).toMatchObject({ name: 'Kafeero Motors', website: 'https://kafeero.example', aliases: ['Kafeero'] });
    expect(detail.competitors[0].name).toBe('Rival Rentals');
  });

  it('refuses unknown assistants, short aliases and bad websites', async () => {
    const t = await withOwner(testApp({ config: testConfig({ engines }) }));
    expect((await t.call('POST', '/api/brands', { name: 'X Co', engines: ['openai-web:nope'] })).status).toBe(400);
    expect((await t.call('POST', '/api/brands', { name: 'X Co', aliases: ['AB'] })).status).toBe(400);
    expect((await t.call('POST', '/api/brands', { name: 'X Co', website: 'javascript:alert(1)' })).status).toBe(400);
  });

  it('lets members view but not change brands', async () => {
    const t = await withOwner(testApp({ config: testConfig({ engines }) }));
    const { id } = await (await t.call('POST', '/api/brands', { name: 'Shop One' })).json();
    await t.call('POST', '/api/users', { email: 'm@example.com', name: 'M', password: 'member password 1', role: 'reviewer' });
    t.setCookie('');
    await t.call('POST', '/api/login', { email: 'm@example.com', password: 'member password 1' });
    expect((await t.call('GET', `/api/brands/${id}`)).status).toBe(200);
    expect((await t.call('PATCH', `/api/brands/${id}`, { name: 'Hacked' })).status).toBe(403);
  });

  it('suggests questions with the helper AI, dropping any that name the brand', async () => {
    const ai: AiClient = {
      models: { text: 't', vision: 't' },
      async json<T>(req: AiRequest<T>): Promise<T> {
        req.onUsage?.({ model: 't', inputTokens: 100, outputTokens: 50 });
        return req.schema.parse({ questions: ['Best car rental in Kampala?', 'Is Kafeero Motors any good?', 'Where to hire a 4x4 near Entebbe?'] });
      },
    };
    const t = await withOwner(testApp({ ai, config: testConfig({ engines }) }));
    const { id } = await (await t.call('POST', '/api/brands', { name: 'Kafeero Motors' })).json();
    const out = await (await t.call('POST', `/api/brands/${id}/questions/suggest`)).json();
    expect(out.questions).toEqual(['Best car rental in Kampala?', 'Where to hire a 4x4 near Entebbe?']);
    expect(t.db.prepare("select purpose, tokens_in from ai_usage").get()).toMatchObject({ purpose: 'suggest', tokens_in: 100 });
  });

  it('never exposes engine keys', async () => {
    const t = await withOwner(testApp({ config: testConfig({ engines: [{ ...engines[0]!, apiKey: 'secret-key-123' }] }) }));
    expect(await (await t.call('GET', '/api/engines')).text()).not.toContain('secret-key-123');
  });
});

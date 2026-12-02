import { describe, it, expect } from 'vitest';
import { askEngine, citationDomain, EngineError } from '../src/engines/index.js';
import type { EngineConfig } from '../src/config.js';

// Simulated provider replies, following each provider's documented response shape.
const engine = (provider: EngineConfig['provider'], over: Partial<EngineConfig> = {}): EngineConfig => ({
  id: `${provider}:m`, kind: provider === 'openai-compatible' ? 'knowledge' : 'web', provider, label: `${provider} test`, model: 'm', baseUrl: `https://${provider}.test/v1`, apiKey: 'sk-secret', ...over,
});

function fake(replies: ({ status: number; body?: unknown; headers?: Record<string, string> } | Error)[]) {
  const calls: { url: string; body: any; headers: Record<string, string> }[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    const r = replies.shift();
    if (!r) throw new Error('no reply left');
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {}), { status: r.status, headers: r.headers });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const noSleep = async () => {};

describe('engines', () => {
  it('OpenAI: reads output_text and url_citation annotations from the Responses API', async () => {
    const f = fake([{ status: 200, body: { output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'Try Kafeero Motors.', annotations: [{ type: 'url_citation', url: 'https://kafeero.example/', title: 'Kafeero' }] }] }], usage: { input_tokens: 12, output_tokens: 30 } } }]);
    const a = await askEngine(engine('openai'), 'best car rental kampala', { fetch: f.fn, sleep: noSleep });
    expect(a).toEqual({ text: 'Try Kafeero Motors.', citations: [{ url: 'https://kafeero.example/', title: 'Kafeero' }], usage: { inputTokens: 12, outputTokens: 30 } });
    expect(f.calls[0]!.url).toBe('https://openai.test/v1/responses');
    expect(f.calls[0]!.body.tools).toEqual([{ type: 'web_search' }]);
    expect(f.calls[0]!.body.input).toBe('best car rental kampala');
  });

  it('Perplexity: prefers search_results, falls back to citations', async () => {
    const f = fake([
      { status: 200, body: { choices: [{ message: { content: 'A' } }], search_results: [{ url: 'https://a.test', title: 'A' }], citations: ['https://ignored.test'] } },
      { status: 200, body: { choices: [{ message: { content: 'B' } }], citations: ['https://b.test'] } },
    ]);
    expect((await askEngine(engine('perplexity'), 'q', { fetch: f.fn, sleep: noSleep })).citations).toEqual([{ url: 'https://a.test', title: 'A' }]);
    expect((await askEngine(engine('perplexity'), 'q', { fetch: f.fn, sleep: noSleep })).citations).toEqual([{ url: 'https://b.test', title: null }]);
  });

  it('Gemini: joins parts, reads grounding chunks, sends the key in a header not the URL', async () => {
    const f = fake([{ status: 200, body: { candidates: [{ content: { parts: [{ text: 'Hello ' }, { text: 'world' }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'rival.example' } }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 7 } } }]);
    const a = await askEngine(engine('gemini'), 'q', { fetch: f.fn, sleep: noSleep });
    expect(a.text).toBe('Hello world');
    expect(citationDomain(a.citations[0]!)).toBe('rival.example');
    expect(f.calls[0]!.url).not.toContain('sk-secret');
    expect(f.calls[0]!.headers['x-goog-api-key']).toBe('sk-secret');
    expect(f.calls[0]!.body.tools).toEqual([{ google_search: {} }]);
  });

  it('OpenRouter: adds :online and reads url_citation annotations', async () => {
    const f = fake([{ status: 200, body: { choices: [{ message: { content: 'x', annotations: [{ type: 'url_citation', url_citation: { url: 'https://c.test', title: 'C' } }] } }] } }]);
    const a = await askEngine(engine('openrouter'), 'q', { fetch: f.fn, sleep: noSleep });
    expect(f.calls[0]!.body.model).toBe('m:online');
    expect(a.citations).toEqual([{ url: 'https://c.test', title: 'C' }]);
  });

  it('model knowledge: plain chat, no citations, reasoning tags removed', async () => {
    const f = fake([{ status: 200, body: { choices: [{ message: { content: '<think>hmm</think>Visit Rival Rentals.' } }], usage: { prompt_tokens: 3, completion_tokens: 4 } } }]);
    const a = await askEngine(engine('openai-compatible'), 'q', { fetch: f.fn, sleep: noSleep });
    expect(a).toEqual({ text: 'Visit Rival Rentals.', citations: [], usage: { inputTokens: 3, outputTokens: 4 } });
  });

  it('retries rate limits, honouring Retry-After', async () => {
    const waits: number[] = [];
    const f = fake([{ status: 429, headers: { 'retry-after': '5' } }, { status: 200, body: { choices: [{ message: { content: 'ok' } }] } }]);
    await askEngine(engine('openai-compatible'), 'q', { fetch: f.fn, sleep: async (ms) => void waits.push(ms) });
    expect(waits).toEqual([5000]);
  });

  it('fails clearly on a rejected key, an empty answer, or a non-JSON page, never leaking the key', async () => {
    const bad = await askEngine(engine('perplexity'), 'q', { fetch: fake([{ status: 401, body: 'key sk-secret invalid' }]).fn, sleep: noSleep }).catch((e) => e);
    expect(bad).toBeInstanceOf(EngineError);
    expect(bad.retryable).toBe(false);
    expect(bad.message).not.toContain('sk-secret');
    await expect(askEngine(engine('openai-compatible'), 'q', { fetch: fake([{ status: 200, body: { choices: [{ message: { content: '   ' } }] } }]).fn, sleep: noSleep })).rejects.toThrow(/empty/);
    await expect(askEngine(engine('openai-compatible'), 'q', { fetch: fake([{ status: 200, body: '<html>maintenance</html>' }]).fn, sleep: noSleep })).rejects.toThrow(/not JSON/);
  });

  it('removes duplicate citations', async () => {
    const f = fake([{ status: 200, body: { choices: [{ message: { content: 'x' } }], citations: ['https://a.test', 'https://a.test'] } }]);
    expect((await askEngine(engine('perplexity'), 'q', { fetch: f.fn, sleep: noSleep })).citations).toHaveLength(1);
  });
});

import type { EngineConfig } from '../config.js';

export type Citation = { url: string; title: string | null };
export type EngineAnswer = { text: string; citations: Citation[]; usage: { inputTokens: number; outputTokens: number } };

/** The assistant could not answer (bad key, outage, empty reply). The message is safe to show. */
export class EngineError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    /** Tokens a reply used even though it could not be used, so the cost is still counted. */
    readonly usage: { inputTokens: number; outputTokens: number } | null = null,
  ) {
    super(message);
  }
}

type Deps = { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number };

/**
 * Asks one assistant one question, exactly as a customer would type it (no system prompt steering the
 * answer), and returns its answer, the links it cited and the tokens it used.
 */
export async function askEngine(engine: EngineConfig, question: string, deps: Deps = {}): Promise<EngineAnswer> {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timeoutMs = deps.timeoutMs ?? 120_000;

  async function post(url: string, headers: Record<string, string>, payload: unknown): Promise<Record<string, unknown>> {
    const waits = [2000, 8000, 20000];
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        const name = (e as Error).name;
        // A timeout may still be billed by the provider, so it is never retried. A refused connection is.
        if (name !== 'TimeoutError' && name !== 'AbortError' && attempt < waits.length) {
          await sleep(waits[attempt]!);
          continue;
        }
        throw new EngineError(name === 'TimeoutError' ? `${engine.label} took too long to answer` : `Could not reach ${engine.label} (${name})`, false);
      }
      if (res.ok) {
        try {
          return (await res.json()) as Record<string, unknown>;
        } catch {
          throw new EngineError(`${engine.label} sent a reply that is not JSON`, false);
        }
      }
      const detail = (await res.text().catch(() => '')).slice(0, 300).split(engine.apiKey || '\u0000').join('***');
      if (res.status === 401 || res.status === 403) throw new EngineError(`${engine.label} rejected the API key`, false);
      if ((res.status === 429 || res.status >= 500) && attempt < waits.length) {
        const after = Number(res.headers.get('retry-after'));
        await sleep(Number.isFinite(after) && after > 0 ? Math.min(after * 1000, 60_000) : waits[attempt]!);
        continue;
      }
      throw new EngineError(`${engine.label} returned HTTP ${res.status}: ${detail}`, res.status === 429 || res.status >= 500);
    }
  }

  const bearer: Record<string, string> = engine.apiKey ? { authorization: `Bearer ${engine.apiKey}` } : {};
  let answer: EngineAnswer;

  try {
  switch (engine.provider) {
    case 'openai': {
      // Responses API with the web search tool: the answer is in output[].content[] items of type
      // output_text, and the sources are its url_citation annotations.
      const out = await post(`${engine.baseUrl}/responses`, bearer, { model: engine.model, input: question, tools: [{ type: 'web_search' }] });
      const parts = ((out.output as { type?: string; content?: { type?: string; text?: string; annotations?: { type?: string; url?: string; title?: string }[] }[] }[]) ?? [])
        .filter((o) => o.type === 'message')
        .flatMap((o) => o.content ?? [])
        .filter((p) => p.type === 'output_text');
      const usage = out.usage as { input_tokens?: number; output_tokens?: number } | undefined;
      answer = {
        text: parts.map((p) => p.text ?? '').join('\n'),
        citations: parts.flatMap((p) => p.annotations ?? []).filter((a) => a.type === 'url_citation' && a.url).map((a) => ({ url: a.url!, title: a.title ?? null })),
        usage: { inputTokens: usage?.input_tokens ?? 0, outputTokens: usage?.output_tokens ?? 0 },
      };
      break;
    }
    case 'perplexity': {
      const out = await post(`${engine.baseUrl}/chat/completions`, bearer, { model: engine.model, messages: [{ role: 'user', content: question }] });
      const msg = (out.choices as { message?: { content?: string } }[] | undefined)?.[0]?.message;
      const results = (out.search_results as { url?: string; title?: string }[] | undefined) ?? [];
      const urls = (out.citations as string[] | undefined) ?? [];
      const usage = out.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      answer = {
        text: msg?.content ?? '',
        citations: results.length ? results.filter((r) => r.url).map((r) => ({ url: r.url!, title: r.title ?? null })) : urls.map((url) => ({ url, title: null })),
        usage: { inputTokens: usage?.prompt_tokens ?? 0, outputTokens: usage?.completion_tokens ?? 0 },
      };
      break;
    }
    case 'gemini': {
      const out = await post(`${engine.baseUrl}/models/${encodeURIComponent(engine.model)}:generateContent`, { 'x-goog-api-key': engine.apiKey }, {
        contents: [{ role: 'user', parts: [{ text: question }] }],
        tools: [{ google_search: {} }],
      });
      const cand = (out.candidates as { content?: { parts?: { text?: string }[] }; groundingMetadata?: { groundingChunks?: { web?: { uri?: string; title?: string } }[] } }[] | undefined)?.[0];
      const usage = out.usageMetadata as { promptTokenCount?: number; candidatesTokenCount?: number } | undefined;
      answer = {
        text: (cand?.content?.parts ?? []).map((p) => p.text ?? '').join(''),
        citations: (cand?.groundingMetadata?.groundingChunks ?? []).filter((g) => g.web?.uri).map((g) => ({ url: g.web!.uri!, title: g.web!.title ?? null })),
        usage: { inputTokens: usage?.promptTokenCount ?? 0, outputTokens: usage?.candidatesTokenCount ?? 0 },
      };
      break;
    }
    case 'openrouter': {
      const model = engine.model.endsWith(':online') ? engine.model : `${engine.model}:online`;
      const out = await post(`${engine.baseUrl}/chat/completions`, bearer, { model, messages: [{ role: 'user', content: question }] });
      const msg = (out.choices as { message?: { content?: string; annotations?: { type?: string; url_citation?: { url?: string; title?: string } }[] } }[] | undefined)?.[0]?.message;
      const usage = out.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      answer = {
        text: msg?.content ?? '',
        citations: (msg?.annotations ?? []).filter((a) => a.type === 'url_citation' && a.url_citation?.url).map((a) => ({ url: a.url_citation!.url!, title: a.url_citation!.title ?? null })),
        usage: { inputTokens: usage?.prompt_tokens ?? 0, outputTokens: usage?.completion_tokens ?? 0 },
      };
      break;
    }
    case 'openai-compatible': {
      const out = await post(`${engine.baseUrl}/chat/completions`, bearer, { model: engine.model, messages: [{ role: 'user', content: question }], max_tokens: 4000, temperature: 0.3 });
      const msg = (out.choices as { message?: { content?: string | null } }[] | undefined)?.[0]?.message;
      const usage = out.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      answer = { text: msg?.content ?? '', citations: [], usage: { inputTokens: usage?.prompt_tokens ?? 0, outputTokens: usage?.completion_tokens ?? 0 } };
      break;
    }
  }
  } catch (e) {
    if (e instanceof EngineError) throw e;
    // A reply in an unexpected shape: the call happened, so it is not retried.
    throw new EngineError(`${engine.label} sent a reply AskMinds could not read`, false);
  }

  answer.text = answer.text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // An empty answer (for example a reply blocked by a safety filter) was still billed: count it, do not retry.
  if (!answer.text) throw new EngineError(`${engine.label} returned an empty answer`, false, answer.usage);
  // Same source cited twice counts once.
  const seen = new Set<string>();
  answer.citations = answer.citations.filter((c) => (seen.has(c.url) ? false : (seen.add(c.url), true))).slice(0, 50);
  return answer;
}

/** "https://www.Example.com/a" → "example.com". Gemini's grounding links are Google redirects whose
 * title holds the real site, so the title is used for those. */
export function citationDomain(c: Citation): string | null {
  try {
    const host = new URL(c.url).hostname.toLowerCase();
    if (host.endsWith('vertexaisearch.cloud.google.com') && c.title && /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(c.title.trim())) {
      return c.title.trim().toLowerCase().replace(/^www\./, '');
    }
    return host.replace(/^www\./, '');
  } catch {
    return null;
  }
}

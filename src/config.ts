import { z } from 'zod';

export type AiConfig = { provider: 'openai' | 'anthropic'; baseUrl: string; apiKey: string; textModel: string; visionModel: string };

/** An AI assistant AskMinds asks questions. "web" engines search the web live; "knowledge" engines answer
 * from what the model already knows and are always labelled that way. */
export type EngineConfig = {
  id: string;
  kind: 'web' | 'knowledge';
  provider: 'openai' | 'perplexity' | 'gemini' | 'openrouter' | 'openai-compatible';
  label: string;
  model: string;
  baseUrl: string;
  apiKey: string;
};

/** Price per million tokens, for cost estimates. Models without a price have "unknown" cost. */
export type Prices = Record<string, { input: number; output: number }>;

export type Config = {
  port: number;
  dataDir: string;
  secretKey: string;
  publicUrl: string | null;
  /** Host names (besides localhost and IP addresses) requests may be addressed to. */
  allowedHosts: string[];
  /** Behind your own reverse proxy: read the client address from X-Forwarded-For. */
  trustProxy: boolean;
  ai: AiConfig | null;
  engines: EngineConfig[];
  prices: Prices;
  maxCallsPerRun: number;
  maxCostPerRunUsd: number | null;
};

const opt = z.string().trim().min(1).optional();
const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(3000),
  DATA_DIR: z.string().default('./data'),
  SECRET_KEY: z
    .string({ error: 'SECRET_KEY is required (64 hex characters; generate with: openssl rand -hex 32)' })
    .regex(/^[0-9a-fA-F]{64}$/, 'SECRET_KEY must be 64 hex characters (generate with: openssl rand -hex 32)'),
  PUBLIC_URL: z.url({ error: 'PUBLIC_URL must be a full address like https://app.example.com' }).optional(),
  ALLOWED_HOSTS: opt,
  TRUST_PROXY: z.enum(['true', 'false', '1', '0']).default('false'),
  AI_PROVIDER: z.enum(['openai', 'anthropic']).optional(),
  AI_BASE_URL: opt,
  AI_API_KEY: opt,
  AI_TEXT_MODEL: opt,
  OPENAI_API_KEY: opt,
  OPENAI_SEARCH_MODEL: opt,
  PERPLEXITY_API_KEY: opt,
  PERPLEXITY_MODEL: z.string().default('sonar'),
  GEMINI_API_KEY: opt,
  GEMINI_MODEL: opt,
  OPENROUTER_API_KEY: opt,
  OPENROUTER_SEARCH_MODELS: opt,
  KNOWLEDGE_BASE_URL: opt,
  KNOWLEDGE_API_KEY: opt,
  KNOWLEDGE_MODELS: opt,
  AI_PRICES: opt,
  MAX_CALLS_PER_RUN: z.coerce.number().int().positive().max(5000).default(200),
  MAX_COST_PER_RUN_USD: z.coerce.number().positive().optional(),
});

const DEFAULT_BASE: Record<AiConfig['provider'], string> = { openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com/v1' };

export function loadConfig(env: Record<string, string | undefined>): Config {
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ''));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) throw new Error(`Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  const e = parsed.data;

  let ai: AiConfig | null = null;
  if (e.AI_PROVIDER) {
    if (!e.AI_TEXT_MODEL) throw new Error('Invalid configuration: AI_TEXT_MODEL is required when AI_PROVIDER is set');
    ai = { provider: e.AI_PROVIDER, baseUrl: (e.AI_BASE_URL ?? DEFAULT_BASE[e.AI_PROVIDER]).replace(/\/+$/, ''), apiKey: e.AI_API_KEY ?? '', textModel: e.AI_TEXT_MODEL, visionModel: e.AI_TEXT_MODEL };
  }

  const engines: EngineConfig[] = [];
  const need = (key: string, model: string | undefined, name: string) => {
    if (!model) throw new Error(`Invalid configuration: ${name} is required when ${key} is set`);
    return model;
  };
  if (e.OPENAI_API_KEY) {
    const model = need('OPENAI_API_KEY', e.OPENAI_SEARCH_MODEL, 'OPENAI_SEARCH_MODEL');
    engines.push({ id: `openai-web:${model}`, kind: 'web', provider: 'openai', label: `OpenAI ${model} (web search)`, model, baseUrl: 'https://api.openai.com/v1', apiKey: e.OPENAI_API_KEY });
  }
  if (e.PERPLEXITY_API_KEY) {
    engines.push({ id: `perplexity:${e.PERPLEXITY_MODEL}`, kind: 'web', provider: 'perplexity', label: `Perplexity ${e.PERPLEXITY_MODEL}`, model: e.PERPLEXITY_MODEL, baseUrl: 'https://api.perplexity.ai', apiKey: e.PERPLEXITY_API_KEY });
  }
  if (e.GEMINI_API_KEY) {
    const model = need('GEMINI_API_KEY', e.GEMINI_MODEL, 'GEMINI_MODEL');
    engines.push({ id: `gemini-web:${model}`, kind: 'web', provider: 'gemini', label: `Gemini ${model} (Google Search)`, model, baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: e.GEMINI_API_KEY });
  }
  if (e.OPENROUTER_API_KEY) {
    for (const model of list(need('OPENROUTER_API_KEY', e.OPENROUTER_SEARCH_MODELS, 'OPENROUTER_SEARCH_MODELS'))) {
      engines.push({ id: `openrouter-web:${model}`, kind: 'web', provider: 'openrouter', label: `${model} via OpenRouter (web search)`, model, baseUrl: 'https://openrouter.ai/api/v1', apiKey: e.OPENROUTER_API_KEY });
    }
  }
  if (e.KNOWLEDGE_MODELS) {
    const baseUrl = (e.KNOWLEDGE_BASE_URL ?? ai?.baseUrl ?? '').replace(/\/+$/, '');
    if (!baseUrl) throw new Error('Invalid configuration: KNOWLEDGE_BASE_URL is required for KNOWLEDGE_MODELS');
    for (const model of list(e.KNOWLEDGE_MODELS)) {
      // Reuse the helper AI's key only when it is for the same host; never send one provider's key to another.
      const key = e.KNOWLEDGE_API_KEY ?? (ai && ai.baseUrl === baseUrl ? ai.apiKey : '');
      engines.push({ id: `knowledge:${model}`, kind: 'knowledge', provider: 'openai-compatible', label: `${model} (model knowledge)`, model, baseUrl, apiKey: key });
    }
  }

  let prices: Prices = {};
  if (e.AI_PRICES) {
    try {
      prices = z.record(z.string(), z.object({ input: z.number().nonnegative(), output: z.number().nonnegative() })).parse(JSON.parse(e.AI_PRICES));
    } catch {
      throw new Error('Invalid configuration: AI_PRICES must be JSON like {"model-id":{"input":0.15,"output":0.6}} (USD per million tokens)');
    }
  }

  return {
    port: e.PORT,
    dataDir: e.DATA_DIR,
    secretKey: e.SECRET_KEY.toLowerCase(),
    publicUrl: e.PUBLIC_URL ?? null,
    trustProxy: e.TRUST_PROXY === 'true' || e.TRUST_PROXY === '1',
    allowedHosts: [...(e.ALLOWED_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean), ...(e.PUBLIC_URL ? [new URL(e.PUBLIC_URL).hostname] : [])],
    ai,
    engines,
    prices,
    maxCallsPerRun: e.MAX_CALLS_PER_RUN,
    maxCostPerRunUsd: e.MAX_COST_PER_RUN_USD ?? null,
  };
}

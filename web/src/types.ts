export type Role = 'owner' | 'reviewer';
export type User = { id: number; email: string; name: string; role: Role; disabled_at?: string | null };

export type Engine = { id: string; label: string; kind: 'web' | 'knowledge'; model: string; provider: string };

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
  visibility?: number | null;
  previousVisibility?: number | null;
  lastRunAt?: string | null;
  running?: boolean;
};
export type Competitor = { id: number; name: string; aliases: string[]; website: string | null };
export type Question = { id: number; text: string; active: number };

export type EngineStat = { engineId: string; kind: 'web' | 'knowledge'; answers: number; mentioned: number; visibility: number | null; avgPosition: number | null };
export type Overview = {
  run: { id: number; status: string; started_at: string; finished_at: string | null; note: string | null } | null;
  answers: number;
  failed: number;
  visibility: number | null;
  avgPosition: number | null;
  byEngine: EngineStat[];
  shareOfVoice: { type: 'brand' | 'competitor'; id: number; name: string; answers: number; share: number | null }[];
  topDomains: { domain: string; citations: number; isBrand: boolean }[];
  gaps: { questionText: string; engineId: string; competitors: string[] }[];
  trend: { runId: number; date: string; visibility: number | null }[];
  spend: { calls: number; costUsd: number; unknownCostCalls: number };
};
export type Recommendation = { priority: 'high' | 'medium' | 'low'; title: string; why: string };
export type SiteItem = { id: string; label: string; passed: boolean; detail: string; fix?: string };
export type Site = { url: string; items: SiteItem[]; passed: number; total: number; checked_at: string };
export type OverviewResponse = { overview: Overview; recommendations: Recommendation[]; site: Site | null; runningRunId: number | null; engineLabels: Record<string, string> };

export type RunSummary = { id: number; status: string; trigger: string; note: string | null; started_at: string; finished_at: string | null; total: number; finished: number; done: number; failed: number; skipped: number };
export type ResultRow = {
  id: number;
  question_text: string;
  engine_id: string;
  engine_kind: 'web' | 'knowledge';
  status: string;
  error: string | null;
  mentions: { entity_type: 'brand' | 'competitor'; entity_id: number; position: number | null }[];
};
export type ResultDetail = {
  result: ResultRow & { answer: string | null; ordered_names: string[] };
  mentions: { entity_type: 'brand' | 'competitor'; entity_id: number; position: number | null; matched: string }[];
  citations: { url: string; domain: string; title: string | null }[];
};
export type Status = {
  helperAi: { configured: boolean; model?: string };
  engines: { id: string; label: string; kind: 'web' | 'knowledge' }[];
  limits: { maxCallsPerRun: number; maxCostPerRunUsd: number | null };
  pricedModels: string[];
  last30Days: { calls: number; estimatedCostUsd: number };
};

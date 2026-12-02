# AskMinds v1 — design

Status: approved approach (Arthur, 2026-12-03); details are Claude's calls, recorded here · Duya Labs, MIT

## 1. Intent

AskMinds shows a business whether AI assistants recommend it. It asks the assistants the questions the
business's customers ask ("best car rental in Kampala", "wholesale food supplier Portland ME"), on a schedule,
and records who gets named, in what order, which sources the assistants cite, and how that changes. Then it
says what to fix.

Why: Arthur wants international, sellable products. AskMinds ships first as open source (bring your own
keys, self-hosted) to get users and feedback without hosting or AI costs; it is built so a paid hosted
version can follow (approach C) without a rewrite.

## 2. Goals

1. **Brands** (workspaces): name, aliases, website, market/location, competitors (with aliases), questions.
   One install holds many brands, so an agency can track all its clients.
2. **Question ideas**: AI suggests 10 realistic customer questions from the brand description; a person edits.
3. **Engines**, each an adapter returning answer text + cited URLs:
   - Live web search: OpenAI (Responses API `web_search` tool), Perplexity (`sonar` models), Gemini
     (`google_search` grounding), OpenRouter (`:online` models).
   - Model knowledge: any OpenAI-compatible chat model with no search (NVIDIA, Ollama, OpenRouter, OpenAI).
     It answers from what the model already knows, which is itself a useful signal.
   A brand chooses which engines to run.
4. **Runs**: every question × every chosen engine, on demand or on a schedule (daily/weekly). Retries with
   back-off; never repeats a paid call for the same run.
5. **Mentions, verifiably**: a brand or competitor counts as mentioned only if one of its names/aliases or its
   domain literally appears in the answer text or citations. The AI may help order the recommendations, but a
   mention it cannot point to in the text is ignored. (Same principle as PromptOrders: the AI never invents data.)
6. **Metrics** per brand, per engine and over time: visibility (share of answers naming the brand), average
   position when named, share of voice vs competitors, top cited domains, questions where competitors appear
   and the brand does not.
7. **Site check** (no AI needed): fetch the brand's website and check what helps AI assistants: robots.txt
   allows AI crawlers (GPTBot, OAI-SearchBot, PerplexityBot, ClaudeBot, Google-Extended), sitemap, llms.txt,
   schema.org Organization/LocalBusiness JSON-LD, title/description, FAQ content, page speed basics (bytes).
8. **Recommendations** from the data: missing on engine X; competitor-cited domains where the brand is absent
   (get listed there); site check failures with the fix.
9. **Costs**: every AI call records tokens and an estimated cost from a configurable price table (free models
   cost 0), per brand. Spending cap per run. This is what a hosted version will bill on.
10. **Reports**: dashboard, answer viewer with mentions highlighted, CSV export.
11. **Demo data**: a demo brand run against real free NVIDIA models (model-knowledge engine) for the README;
    web-search engines are tested against simulated provider replies.

## 3. Non-goals (v1)

Billing, sign-up, hosted multi-tenant (that is C). Scraping consumer chat apps (against terms; APIs only).
Rank tracking for classic Google results. Content generation.

## 4. Anti-goals

- Reporting a mention that is not in the answer.
- Hiding that a result came from a model without live search (always labelled "model knowledge").
- Runaway AI spend (caps, no automatic re-runs of paid calls).
- Secrets in the repo or the UI.

## 5. Constraints

Same as PromptOrders: solo build, low-memory laptop, lean tests; Node 22 + node:sqlite + Hono + React/Vite +
Docker; NVIDIA free models for real tests; providers that need paid keys are verified with simulated replies
following each provider's documented response shape (stated in docs as "tested against simulated replies").
Site check uses only public HTTP fetches of the brand's own site (timeouts, size limits, no private IPs).

## 6. Approaches considered

| Approach | Decision |
|---|---|
| **PromptOrders stack (Node + SQLite + Docker), self-hosted, BYO keys, multi-brand + cost metering built in** | **Chosen** — fastest open-source release; grows into hosted |
| Cloudflare Workers + D1 | Rejected: self-hosters would need a Cloudflare account |
| CLI only | Rejected: no dashboards; rebuild needed for hosted |

## 7. Reuse from PromptOrders

config/env loading, node:sqlite + migrations, accounts/sessions/CSRF/audit/sign-in limits, job runner,
OpenAI-compatible + Anthropic AI client, CSV helpers, React shell and styles, Docker/CI, review checklist.

## 8. Left to the builder

Schema details, prompts, chart rendering (plain SVG, no chart library), exact UI layout.

# AskMinds

**Find out whether AI assistants recommend your business, and what to fix when they don't.**

More and more customers ask ChatGPT, Gemini, Perplexity or Claude "what's the best ... near me?" instead of
searching Google. AskMinds asks those assistants the questions *your* customers ask, on a schedule, and
shows who gets named, in what order, which websites the assistants cite, and how that changes over time.
Then it tells you what to do about it.

Open source, self-hosted, bring your own AI keys. Built by [Duya Labs](https://duyalabs.xyz). MIT licensed.

![Overview: visibility, position, who gets named, and what to do next](docs/screenshots/overview.png)

**[Watch the 24-second demo](docs/media/askminds-demo.mp4)**

| Every answer, with tracked names highlighted | Website check |
| --- | --- |
| ![Answer viewer](docs/screenshots/answer.png) | ![Website check](docs/screenshots/website.png) |

*Screenshots are from the bundled demo (`npm run demo`) tracking ERPNext against Odoo, Dolibarr, iDempiere and
Tryton, answered by free NVIDIA-hosted models. Those are model-knowledge answers, so they show what the models
learned in training, not a live web search.*

## What you get

- **Visibility**: the share of answers that name your business, overall and per assistant.
- **Position**: where you appear in the list of recommendations when you are named.
- **Who gets named instead**: share of voice against the competitors you track, and every question where a
  competitor was named and you were not.
- **Sources**: the websites the assistants cite most for your questions (get listed there).
- **Website check**: whether your site lets AI crawlers in, has a sitemap, `llms.txt`, business details in
  structured data, a clear title and description, and FAQ content.
- **A to-do list** built from all of the above, most important first.
- **Every answer**, with your name and your competitors' highlighted, and a CSV export.
- **Many brands per install**, so an agency can track all its clients. Runs on demand, daily or weekly.

## Honest by design

- **A mention only counts if it is in the answer.** Your name, an alias or your domain has to appear in the
  answer text or its cited sources, as a whole word. An AI helps order the recommendations, but any name it
  returns that is not in the answer is thrown away.
- **Live search vs. model knowledge is always labelled.** Assistants with web search answer the way the apps
  do today. Assistants without it answer from what they learned in training; AskMinds says so on every
  result, because the two tell you different things.
- **Spending stays bounded.** Every AI call is counted per brand with an estimated cost; a run stops at your
  call or cost limit (helper-AI calls included), and a question is asked once per run: a timeout or an empty
  reply is recorded as failed, not paid for again. If a cost limit is set, every model needs a price first.
- **Shared platforms are matched by exact page.** If your "website" is a Facebook or Instagram page, only a
  citation of that page counts, never any facebook.com link.

## Quick start

You need Node.js 22.13 or newer.

```bash
git clone https://github.com/DUYA-LABS/askminds.git
cd askminds
npm install
cp .env.example .env     # add a SECRET_KEY and at least one assistant (see below)
npm run build
npm run demo             # optional: a demo brand with competitors and questions, run against your assistants
npm start
```

Open http://localhost:3000.

### Choosing assistants

Set any you have keys for in `.env` ([docs/assistants.md](docs/assistants.md)):

| Assistant | Kind | Needs |
|---|---|---|
| OpenAI (Responses API with web search) | live web search | `OPENAI_API_KEY`, `OPENAI_SEARCH_MODEL` |
| Perplexity | live web search | `PERPLEXITY_API_KEY` |
| Gemini with Google Search | live web search | `GEMINI_API_KEY`, `GEMINI_MODEL` |
| OpenRouter `:online` models | live web search | `OPENROUTER_API_KEY`, `OPENROUTER_SEARCH_MODELS` |
| Any OpenAI-compatible model (NVIDIA, Ollama, ...) | model knowledge | `KNOWLEDGE_BASE_URL`, `KNOWLEDGE_MODELS` |

The free NVIDIA API (build.nvidia.com) is enough to try it: it runs the model-knowledge checks for real.

### With Docker

```bash
cp .env.example .env     # edit it
docker compose up -d --build
docker compose exec askminds node dist/cli.js demo   # optional
```

## How it is built

One Node.js process: a [Hono](https://hono.dev) API, a job runner and SQLite (built into Node), plus a React
web app. Nothing else to run.

```
src/
  engines/      one adapter per assistant (OpenAI, Perplexity, Gemini, OpenRouter, OpenAI-compatible)
  analysis/     verifiable mention detection and recommendation order
  runs/         questions x assistants as jobs, with call and spending limits, schedules
  metrics/      visibility, position, share of voice, sources, gaps, trend, recommendations
  sitecheck/    the website check (public addresses only, checked at connection time)
  brands/       brands, competitors, questions, AI question ideas
web/            the React interface
```

## Status

The web-search adapters follow each provider's documented API and are tested against simulated replies in
that format; the model-knowledge adapter is tested against real models. Reports from people running the
web-search assistants with their own keys are very welcome.

## Development

```bash
npm run dev      # API with reload
npx vite web     # web app with reload (proxies /api)
npm test
npm run typecheck
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [docs/security.md](docs/security.md).

## License

MIT © Duya Labs

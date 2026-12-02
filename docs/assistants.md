# AI assistants

AskMinds asks two kinds of assistant. Set any you have keys for in `.env`; each brand chooses which to use.

## Live web search

These search the web while answering, like the ChatGPT, Gemini and Perplexity apps. Their answers include the
sources they cited, which AskMinds counts.

| Provider | Settings | Notes |
|---|---|---|
| OpenAI | `OPENAI_API_KEY`, `OPENAI_SEARCH_MODEL` | Uses the Responses API with the `web_search` tool. Pick a model that supports web search. |
| Perplexity | `PERPLEXITY_API_KEY`, `PERPLEXITY_MODEL` (default `sonar`) | Sources come from `search_results` (or `citations`). |
| Gemini | `GEMINI_API_KEY`, `GEMINI_MODEL` | Uses grounding with Google Search. Sources come from grounding metadata. |
| OpenRouter | `OPENROUTER_API_KEY`, `OPENROUTER_SEARCH_MODELS` | One key, many models. `:online` (web search) is added to each model id. |

## Model knowledge

`KNOWLEDGE_MODELS` lists models on any OpenAI-compatible API (`KNOWLEDGE_BASE_URL`): NVIDIA's free API,
Ollama on your own machine, OpenRouter, OpenAI and others. They answer from what they learned in training,
with no live search, so they show whether your business is part of what the model already knows. Results are
always labelled "model knowledge".

Reasoning models can spend their whole answer budget thinking; AskMinds allows up to 4,000 tokens per answer.

## Helper AI

`AI_PROVIDER`, `AI_BASE_URL`, `AI_API_KEY`, `AI_TEXT_MODEL` set a helper used to suggest questions and to
order the recommendations in an answer. It is optional: without it, positions follow the order names appear.

## Costs

Set `AI_PRICES` (USD per million tokens, per model id) to see estimated costs. `MAX_CALLS_PER_RUN` and
`MAX_COST_PER_RUN_USD` bound every run; a run that reaches a limit stops and says so.

## What is sent

Each question goes to each chosen assistant exactly as written, with no system prompt steering the answer.
The helper AI receives the answer text when ordering recommendations, and the brand's name, description,
market, website and competitor names when suggesting questions.

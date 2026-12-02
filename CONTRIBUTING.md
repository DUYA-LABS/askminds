# Contributing

1. **A mention must be in the answer.** Changes to detection must keep the rule that a brand counts only when
   its name, alias or domain appears in the answer or its sources. Add a test for every new case.
2. **Label what you measure.** Live search and model knowledge stay distinguishable everywhere.
3. **Bound spending.** New features that call an AI record usage per brand and respect the run limits.
4. **Tests first.** `npm test` and `npm run typecheck` must pass.

## Adding an assistant

Add a provider to `askEngine` in `src/engines/index.ts`, returning answer text, cited URLs and token usage.
Add a simulated-reply test in `test/engines.test.ts` that follows the provider's documented response shape,
and a config entry in `src/config.ts`.

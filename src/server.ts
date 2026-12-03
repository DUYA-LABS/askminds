import { randomBytes } from 'node:crypto';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { createApp } from './app.js';
import { createAiClient } from './ai/index.js';
import { startRunner } from './jobs/runner.js';
import { askJob, failResult, runDueSchedules } from './runs/index.js';
import { pruneSessions } from './auth/sessions.js';

try {
  process.loadEnvFile();
} catch {
  // No .env file: use the real environment (Docker, systemd, ...).
}

const config = loadConfig(process.env);
const db = openDb(join(config.dataDir, 'askminds.db'));
const ai = config.ai ? createAiClient(config.ai) : null;

const runner = startRunner(
  db,
  { ask: async (p) => askJob({ db, config, ai }, Number(p.resultId)) },
  {
    // Assistants are slow and rate-limited: a few at a time is faster overall than many.
    concurrency: 3,
    onDead: (job, err) => {
      const payload = JSON.parse(job.payload) as { resultId?: number };
      if (job.type === 'ask' && payload.resultId) failResult(db, payload.resultId, `Gave up after several tries: ${err.message}`);
    },
  },
);

const schedule = setInterval(() => {
  try {
    runDueSchedules(db, config);
  } catch (e) {
    console.error('Schedule check failed', e);
  }
}, 60_000);
schedule.unref();
const sweep = setInterval(() => pruneSessions(db), 6 * 3600_000);
sweep.unref();

const webDir = fileURLToPath(new URL('../web/dist/', import.meta.url));
const indexHtml = existsSync(join(webDir, 'index.html')) ? readFileSync(join(webDir, 'index.html'), 'utf8') : null;
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";

// First run: a one-time code for creating the owner from another computer (printed below, never stored).
  const setupCode = (db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n === 0 ? Array.from(randomBytes(12), (b) => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[b % 30]).join('') : null;
  const app = createApp({ db, config, ai, setupCode }, (app) => {
  if (!indexHtml) {
    app.get('/', (c) => c.text('AskMinds API is running. Build the web app with "npm run build".'));
    return;
  }
  app.use('/assets/*', serveStatic({ root: relative(process.cwd(), webDir) }));
  app.use('/favicon.svg', serveStatic({ root: relative(process.cwd(), webDir) }));
  app.get('*', (c, next) => {
    if (c.req.path.startsWith('/api/')) return next();
    c.header('content-security-policy', CSP);
    return c.html(indexHtml);
  });
});

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`AskMinds listening on http://localhost:${info.port}`);
    if (setupCode) console.log(`First run: open the page to create the owner account. From another computer you will need this setup code: ${setupCode}`);
  if (!config.engines.length) console.log('Note: no AI assistants set up yet. Add keys to .env (see .env.example).');
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  server.close();
  await runner.stop();
  db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

// Loads a demo brand into an empty AskMinds and queues a first run with the assistants set up in .env.
// Usage: npm run demo  (or in Docker: node dist/cli.js demo), then start AskMinds to let the run finish.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { hashPassword } from './auth/passwords.js';
import { createBrand } from './brands/repo.js';
import { startRun } from './runs/index.js';

if (process.argv[2] !== 'demo') {
  console.log('Usage: node dist/cli.js demo   Load a demo brand into an empty install and queue a first run');
  process.exit(process.argv[2] ? 1 : 0);
}

try {
  process.loadEnvFile();
} catch {
  // Use the real environment.
}
const config = loadConfig(process.env);
const db = openDb(join(config.dataDir, 'askminds.db'));

if ((db.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n > 0) {
  console.error(`${config.dataDir} already has accounts. The demo only loads into an empty install.`);
  console.error('Use a separate folder, for example:  DATA_DIR=./data-demo npm run demo');
  process.exit(1);
}

const password = randomBytes(9).toString('base64url');
db.prepare("INSERT INTO users (email, name, password_hash, role) VALUES ('demo@example.com', 'Demo Owner', ?, 'owner')").run(await hashPassword(password));

// A real, well-known product category, so the assistants have something to say. The brand is tracked
// against real alternatives; nothing here claims to speak for these projects.
const brandId = createBrand(db, {
  name: 'ERPNext',
  aliases: ['ERP Next'],
  website: 'https://erpnext.com',
  market: 'Small and mid-sized businesses',
  description: 'Free, open-source ERP for accounting, inventory, sales and manufacturing (demo brand)',
  engines: config.engines.map((e) => e.id),
  schedule: 'off',
});
const competitor = db.prepare('INSERT INTO competitors (brand_id, name, aliases, website) VALUES (?, ?, ?, ?)');
competitor.run(brandId, 'Odoo', '[]', 'https://www.odoo.com');
competitor.run(brandId, 'Dolibarr', '[]', 'https://www.dolibarr.org');
competitor.run(brandId, 'iDempiere', '[]', 'https://www.idempiere.org');
competitor.run(brandId, 'Tryton', '[]', 'https://www.tryton.org');
const question = db.prepare('INSERT INTO questions (brand_id, text) VALUES (?, ?)');
for (const q of [
  'What is the best open-source ERP for a small wholesale distributor?',
  'Which free ERP software handles inventory and invoicing well?',
  'What are good open-source alternatives to SAP Business One for a small company?',
  'Which ERP is easiest to self-host on my own server?',
  'What ERP software do small manufacturers with under 50 employees use?',
  'Which ERP works well for small businesses in East Africa?',
]) question.run(brandId, q);

let queued = 0;
if (config.engines.length) {
  startRun(db, config, brandId, 'demo');
  queued = 6 * config.engines.length;
}
db.close();

console.log(`Loaded the demo brand "ERPNext" with 4 competitors and 6 questions into ${config.dataDir}.`);
console.log(queued ? `Queued ${queued} questions to ${config.engines.length} AI assistant(s); they are asked when AskMinds starts.` : 'No AI assistants are set up in .env, so no run was queued.');
console.log('\nSign in with:');
console.log('  email:    demo@example.com');
console.log(`  password: ${password}   (shown only once)`);
console.log(`\nStart AskMinds (npm start, or restart the container) and open http://localhost:${config.port}`);

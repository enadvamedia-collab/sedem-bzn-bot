import { makeSuggester } from '../ai/suggest.js';
import { start } from '../api/main.js';
import { loadConfig, loadDotEnv } from '../core/config.js';
import { hashPassword, randomToken } from '../core/crypto.js';
import { connectLocal, connectPg, migrate } from '../db/db.js';
import { FakeApi } from '../meta/graph.js';
import { seedDemo } from './demo-data.js';

loadDotEnv();
const cfg = loadConfig();
if (cfg.APP_MODE !== 'demo') throw new Error('npm run dev deluje samo v načinu demo.');
const { mkdirSync } = await import('node:fs');
mkdirSync('.data', { recursive: true });
const db = cfg.DATABASE_URL ? await connectPg(cfg.DATABASE_URL) : await connectLocal('.data/db');
await migrate(db);
await seedDemo({ db, cfg, ai: makeSuggester({ ...cfg, AI_PROVIDER: 'local' }), meta: new FakeApi(), log: () => undefined });
if (!(await db.query('SELECT 1 FROM users LIMIT 1')).rows.length) {
  const password = process.env.DEMO_PASSWORD ?? randomToken(12);
  await db.query('INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$2,$3,$4)', ['admin', 'Skrbnik', await hashPassword(password), 'owner']);
  console.log(`\n  Prijava: admin / ${password}\n  (geslo shranite; za novo zbrišite mapo .data)\n`);
}
await start(db);

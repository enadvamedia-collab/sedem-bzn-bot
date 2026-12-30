import { loadConfig, loadDotEnv } from '../core/config.js';
import { connectLocal, connectPg } from '../db/db.js';
export async function open() { loadDotEnv(true); const cfg = loadConfig(); return { cfg, db: cfg.DATABASE_URL ? await connectPg(cfg.DATABASE_URL) : await connectLocal('.data/db') }; }
export const run = (fn: () => Promise<void>) => fn().then(() => process.exit(0), (e) => { console.error(e?.message ?? e); process.exit(1); });

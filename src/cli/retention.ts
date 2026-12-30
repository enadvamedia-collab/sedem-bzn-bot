import { runRetention } from '../core/retention.js';
import { open, run } from './env.js';
run(async () => { const { db, cfg } = await open(); const r = await runRetention(db, cfg); console.log(`Izbrisano: ${r.messages} sporočil, ${r.profiles} profilov.`); await db.close(); });

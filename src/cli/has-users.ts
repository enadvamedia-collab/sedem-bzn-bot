import { open, run } from './env.js';
run(async () => { const { db } = await open(); console.log((await db.query('SELECT 1 FROM users LIMIT 1')).rows.length ? 'yes' : 'no'); await db.close(); });

import { migrate } from '../db/db.js';
import { open, run } from './env.js';
run(async () => { const { db } = await open(); const r = await migrate(db); console.log(r.length ? `Izvedeno: ${r.join(', ')}` : 'Baza je posodobljena.'); await db.close(); });

import { start } from './main.js';
start().catch((e) => { console.error(`Zagon ni uspel: ${e?.message ?? e}`); process.exit(1); });

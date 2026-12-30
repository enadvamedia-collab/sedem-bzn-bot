import { publishDue } from '../core/content.js';
import { GraphApi } from '../meta/graph.js';
import { makeSuggester } from '../ai/suggest.js';
import { open, run } from './env.js';
// Cron vsakih 5 minut: gostovanje aplikacijo brez obiskov uspava, zakazane objave pa ne smejo čakati.
run(async () => {
  const { db, cfg } = await open();
  if (cfg.APP_MODE === 'live') { const n = await publishDue({ db, cfg, ai: makeSuggester(cfg), meta: new GraphApi(cfg), log: (msg, extra) => console.log(JSON.stringify({ msg, ...extra })) }); if (n) console.log(`Zakazane objave: ${n}`); }
  await db.close();
});

import { makeSuggester } from '../ai/suggest.js';
import { loadConfig, loadDotEnv } from '../core/config.js';
import type { Ctx } from '../core/inbox.js';
import { publishDue } from '../core/content.js';
import { syncMentions } from '../core/mentions.js';
import { syncComments } from '../core/sync.js';
import { runRetention } from '../core/retention.js';
import { connectLocal, connectPg, type Db } from '../db/db.js';
import { FakeApi, GraphApi } from '../meta/graph.js';
import { buildApp } from './app.js';

export const log: Ctx['log'] = (msg, extra) => console.log(JSON.stringify({ at: new Date().toISOString(), msg, ...extra }));

export async function start(db?: Db) {
  if (!db) loadDotEnv(process.env.NODE_ENV === 'production');
  const cfg = loadConfig();
  const d = db ?? (cfg.DATABASE_URL ? await connectPg(cfg.DATABASE_URL) : await connectLocal('.data/db'));
  const ctx: Ctx = { db: d, cfg, ai: makeSuggester(cfg), meta: cfg.APP_MODE === 'live' ? new GraphApi(cfg) : new FakeApi(), log };
  const app = buildApp(ctx);
  await app.listen({ port: cfg.PORT, host: cfg.HOST });
  log('zagnano', { mode: cfg.APP_MODE, url: cfg.APP_BASE_URL });
  // Rezerva; v produkciji brisanje vsak dan zažene tudi cron (npm run retention).
  const clean = () => runRetention(d, cfg).catch((e) => log('brisanje ni uspelo', { error: String(e?.message ?? e).slice(0, 120) }));
  setTimeout(clean, 10_000).unref();
  setInterval(clean, 6 * 3600_000).unref();
  // Zakazane objave: v produkciji jih proži tudi cron (publish-due), ker gostovanje aplikacijo lahko uspava.
  setInterval(() => publishDue(ctx).catch((e) => log('razpored ni uspel', { error: String(e?.message ?? e).slice(0, 120) })), 30_000).unref();
  // Teče, dokler je aplikacija prebujena; uporabnik lahko osveži tudi ročno.
  if (cfg.APP_MODE === 'live') {
    setInterval(() => syncComments(ctx).catch(() => undefined), 3 * 60_000).unref();
    setInterval(() => syncMentions(ctx).catch(() => undefined), 60 * 60_000).unref();
  }
  const stop = async () => { await app.close(); await d.close(); process.exit(0); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}

import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { budgetAd, checkAd, major, pauseAd, publishAd, saveAd } from '../core/ads.js';
import { audit } from '../core/audit.js';
import { approvePost, createPost, publishPost, refreshMetrics, resolvePost, updatePost } from '../core/content.js';
import { decrypt } from '../core/crypto.js';
import { AppError, notFound } from '../core/errors.js';
import type { Ctx } from '../core/inbox.js';
import { fetchFeed, parseFeed, syncMentions } from '../core/mentions.js';
import { syncComments } from '../core/sync.js';
import type { AdReport } from '../meta/graph.js';

interface Guards { view: object; edit: object; own: object }
export function registerModules(app: FastifyInstance, ctx: Ctx, { view, edit, own }: Guards, readFeed = fetchFeed): void {
  const { db, cfg } = ctx, idOf = (r: FastifyRequest) => z.uuid().parse((r.params as { id: string }).id), me = (r: FastifyRequest) => r.user!.name;
  const Net = z.enum(['facebook', 'instagram']);
  const connected = async () => { if (!(await db.query('SELECT 1 FROM connections LIMIT 1')).rows.length) throw new AppError(409, 'Najprej povežite stran v Nastavitvah.'); };

  app.post('/api/comments/sync', edit, async () => { await connected(); const r = await syncComments(ctx); if (r.errors.length && !r.added) throw new AppError(502, r.errors.join(' ')); return r; });

  // ── Objave ──
  const Post = z.object({ body: z.string().max(8000), networks: z.array(Net).max(2).transform((n) => [...new Set(n)]), image: z.string().max(5_600_000).nullable().optional() });
  app.get('/api/posts', view, async () => ({
    ig: !!(await db.query('SELECT 1 FROM connections WHERE ig_id IS NOT NULL LIMIT 1')).rows.length, connected: !!(await db.query('SELECT 1 FROM connections LIMIT 1')).rows.length,
    posts: (await db.query(`SELECT p.id, p.body, p.networks, p.status, p.created_by, p.approved_by, p.created_at, p.image IS NOT NULL AS has_image, p.image_key, c.page_name, c.ig_username,
      COALESCE((SELECT json_agg(json_build_object('platform', t.platform, 'state', t.state, 'url', t.url, 'error', t.error, 'metrics', t.metrics, 'metrics_at', t.metrics_at, 'published_at', t.published_at) ORDER BY t.platform) FROM post_targets t WHERE t.post_id = p.id), '[]'::json) AS targets
      FROM posts p JOIN connections c ON c.id = p.connection_id ORDER BY p.created_at DESC LIMIT 100`)).rows
  }));
  app.post('/api/posts', { ...edit, bodyLimit: 6_000_000 }, async (r) => ({ id: await createPost(ctx, me(r), Post.parse(r.body)) }));
  app.put('/api/posts/:id', { ...edit, bodyLimit: 6_000_000 }, async (r) => { await updatePost(ctx, me(r), idOf(r), Post.parse(r.body)); return {}; });
  app.post('/api/posts/:id/approve', edit, async (r) => { await approvePost(ctx, me(r), idOf(r)); return {}; });
  app.post('/api/posts/:id/publish', edit, async (r) => publishPost(ctx, me(r), idOf(r)));
  app.post('/api/posts/:id/resolve', edit, async (r) => { const b = z.object({ platform: Net, published: z.boolean() }).parse(r.body); await resolvePost(ctx, me(r), idOf(r), b.platform, b.published); return {}; });
  app.delete('/api/posts/:id', edit, async (r) => {
    if ((await db.query(`SELECT 1 FROM post_targets WHERE post_id = $1 AND state IN ('publishing','unknown')`, [idOf(r)])).rows.length) throw new AppError(409, 'Najprej preverite izid objave.');
    if ((await db.query('DELETE FROM posts WHERE id = $1 RETURNING id', [idOf(r)])).rows.length) await audit(db, me(r), 'Objave', 'Objava odstranjena iz aplikacije'); return {};
  });
  app.post('/api/posts/metrics', edit, async () => { const r = await refreshMetrics(ctx); if (r.failed && !r.updated) throw new AppError(502, 'Statistike ni bilo mogoče prebrati.'); return r; });
  /** Javno, ker sliko bere Meta. Naslov je naključen in deluje samo za potrjene objave. */
  app.get('/media/:file', async (r, reply) => {
    const k = z.uuid().safeParse(String((r.params as { file: string }).file).replace(/\.jpg$/, ''));
    const p = k.success ? (await db.query(`SELECT image FROM posts WHERE image_key = $1 AND status = 'approved' AND image IS NOT NULL`, [k.data])).rows[0] : null;
    if (!p) throw new AppError(404, 'Ne obstaja.');
    return reply.type('image/jpeg').header('cache-control', 'private, max-age=300').header('x-robots-tag', 'noindex').send(Buffer.from(p.image));
  });
  app.get('/api/posts/:id/image', view, async (r, reply) => {
    const p = (await db.query('SELECT image FROM posts WHERE id = $1 AND image IS NOT NULL', [idOf(r)])).rows[0];
    if (!p) throw notFound('Slika');
    return reply.type('image/jpeg').header('cache-control', 'private, no-cache').send(Buffer.from(p.image));
  });

  // ── Oglasi: pregled ──
  const cache = new Map<string, { at: number; data: AdReport }>();
  app.get('/api/ads', view, async (r) => {
    const { days } = z.object({ days: z.enum(['7', '30', '90']).default('30').transform(Number) }).parse(r.query);
    const a = (await db.query('SELECT * FROM ad_connections ORDER BY connected_at LIMIT 1')).rows[0];
    if (!a) return { account: null };
    const account = { name: a.name, currency: a.currency, expiresAt: a.expires_at };
    const key = `${a.id}|${a.connected_at}|${days}`, hit = cache.get(key);
    if (hit && Date.now() - hit.at < 300_000) return { account, report: hit.data, at: new Date(hit.at) };
    let data: AdReport;
    try { data = await ctx.meta.adReport(a.account_id, decrypt(a.user_token_enc, cfg.encryptionKey), days); } catch (e) { throw new AppError(502, `Oglasov ni bilo mogoče prebrati. ${(e as Error).message}`); }
    if (cache.size > 50) cache.clear();
    cache.set(key, { at: Date.now(), data }); return { account, report: data, at: new Date() };
  });
  app.delete('/api/ads/connection', own, async (r) => { const x = (await db.query('DELETE FROM ad_connections RETURNING name')).rows[0]; cache.clear(); if (x) await audit(db, me(r), 'Oglasi', `Odstranjen oglasni račun »${x.name}«`); return {}; });

  // ── Oglasi: ustvarjanje. Osnutek pripravi urednik, denar potrdi samo lastnik; ustavi lahko oba. ──
  const Ad = z.object({
    name: z.string().trim().min(2).max(80), kind: z.enum(['new', 'post']), body: z.string().max(2000).default(''), headline: z.string().max(100).default(''), link: z.url().max(1000).nullable().optional(),
    image: z.string().max(5_600_000).nullable().optional(), postId: z.string().max(100).nullable().optional(), countries: z.array(z.enum(['SI', 'HR', 'AT', 'IT', 'HU'])).min(1).max(5).transform((c) => [...new Set(c)]),
    ageMin: z.number().int().min(18).max(65), ageMax: z.number().int().min(18).max(65), instagram: z.boolean(), payor: z.string().trim().min(2).max(200), beneficiary: z.string().trim().min(2).max(200),
    budget: z.number().positive().max(1_000_000), startAt: z.iso.datetime().nullable(), endAt: z.iso.datetime()
  });
  app.get('/api/ads/created', view, async () => {
    await db.query(`UPDATE ads SET state = 'unknown' WHERE state = 'publishing' AND attempted_at < now() - interval '5 minutes'`);
    const rows = (await db.query(`SELECT id, name, kind, body, headline, link, image IS NOT NULL AS has_image, source_post_id, source_post_text, countries, age_min, age_max, instagram, payor, beneficiary, budget, currency, start_at, end_at, version, state, paused, error, page_name, account_id, campaign_id, created_by, confirmed_by, published_at FROM ads ORDER BY created_at DESC LIMIT 100`)).rows;
    const c = (await db.query('SELECT ig_id, page_name FROM connections ORDER BY connected_at LIMIT 1')).rows[0];
    return { ads: rows.map((a) => ({ ...a, budget: major(a.budget, a.currency) })), max: cfg.AD_MAX_BUDGET, currency: (await db.query('SELECT currency FROM ad_connections LIMIT 1')).rows[0]?.currency ?? null, page: c?.page_name ?? null, ig: !!c?.ig_id };
  });
  app.get('/api/ads/page-posts', edit, async () => {
    const c = (await db.query('SELECT page_id, page_token_enc FROM connections ORDER BY connected_at LIMIT 1')).rows[0];
    if (!c) throw new AppError(409, 'Najprej povežite stran v Nastavitvah.');
    try { return await ctx.meta.pagePosts(c.page_id, decrypt(c.page_token_enc, cfg.encryptionKey)); } catch (e) { throw new AppError(502, `Objav strani ni bilo mogoče prebrati. ${(e as Error).message}`); }
  });
  app.post('/api/ads/created', { ...edit, bodyLimit: 6_000_000 }, async (r) => ({ id: await saveAd(ctx, me(r), Ad.parse(r.body)) }));
  app.put('/api/ads/created/:id', { ...edit, bodyLimit: 6_000_000 }, async (r) => ({ id: await saveAd(ctx, me(r), Ad.parse(r.body), idOf(r)) }));
  app.post('/api/ads/created/:id/publish', own, async (r) => {
    // Izjava je obvezna: posebne kategorije pri Meti zahtevajo druge nastavitve, politični oglasi v EU niso dovoljeni.
    const { version } = z.object({ version: z.number().int(), notSpecial: z.literal(true) }).parse(r.body);
    const state = await publishAd(ctx, me(r), idOf(r), version); cache.clear(); return { state };
  });
  app.post('/api/ads/created/:id/check', edit, async (r) => ({ state: await checkAd(ctx, me(r), idOf(r)) }));
  app.post('/api/ads/created/:id/pause', edit, async (r) => { await pauseAd(ctx, me(r), idOf(r), true); cache.clear(); return {}; });
  app.post('/api/ads/created/:id/resume', own, async (r) => { await pauseAd(ctx, me(r), idOf(r), false); cache.clear(); return {}; });
  app.post('/api/ads/created/:id/budget', own, async (r) => { await budgetAd(ctx, me(r), idOf(r), z.object({ amount: z.number().positive().max(1_000_000) }).parse(r.body).amount); return {}; });
  app.delete('/api/ads/created/:id', edit, async (r) => {
    if (!(await db.query(`DELETE FROM ads WHERE id = $1 AND state IN ('draft','failed') RETURNING id`, [idOf(r)])).rows.length) throw new AppError(409, 'Izbrisati je mogoče samo osnutek.');
    await audit(db, me(r), 'Oglasi', 'Izbrisan osnutek oglasa'); return {};
  });
  app.get('/api/ads/created/:id/image', view, async (r, reply) => {
    const p = (await db.query('SELECT image FROM ads WHERE id = $1 AND image IS NOT NULL', [idOf(r)])).rows[0];
    if (!p) throw notFound('Slika');
    return reply.type('image/jpeg').header('cache-control', 'private, no-cache').send(Buffer.from(p.image));
  });

  // ── Javne omembe ──
  app.get('/api/mentions', view, async (r) => {
    const q = z.object({ show: z.enum(['open', 'done', 'negative', 'all']).default('open') }).parse(r.query);
    return {
      items: (await db.query(`SELECT m.id, m.url, m.title, m.summary, m.keyword, m.tone, m.done, m.published_at, s.name AS source FROM mentions m JOIN mention_sources s ON s.id = m.source_id
        WHERE $1 = 'all' OR ($1 = 'open' AND NOT m.done) OR ($1 = 'done' AND m.done) OR ($1 = 'negative' AND m.tone = 'negative') ORDER BY m.published_at DESC LIMIT 200`, [q.show])).rows,
      stats: (await db.query(`SELECT count(*)::int AS week, count(*) FILTER (WHERE tone = 'positive')::int AS positive, count(*) FILTER (WHERE tone = 'neutral')::int AS neutral, count(*) FILTER (WHERE tone = 'negative')::int AS negative FROM mentions WHERE published_at > now() - interval '7 days'`)).rows[0],
      keywords: (await db.query('SELECT id, word FROM mention_keywords ORDER BY word')).rows,
      sources: (await db.query('SELECT id, name, url, last_ok, last_error FROM mention_sources ORDER BY name')).rows
    };
  });
  app.post('/api/mentions/sync', edit, async () => syncMentions(ctx, readFeed));
  app.put('/api/mentions/:id', edit, async (r) => {
    const b = z.object({ tone: z.enum(['positive', 'neutral', 'negative']).nullable().optional(), done: z.boolean().optional() }).parse(r.body);
    if (!(await db.query('UPDATE mentions SET tone = CASE WHEN $2 THEN $3 ELSE tone END, done = COALESCE($4, done) WHERE id = $1 RETURNING id', [idOf(r), b.tone !== undefined, b.tone ?? null, b.done ?? null])).rows.length) throw notFound('Omemba');
    return {};
  });
  app.post('/api/mentions/keywords', edit, async (r) => {
    const { word } = z.object({ word: z.string().trim().min(3).max(80) }).parse(r.body);
    await db.query('INSERT INTO mention_keywords (word) VALUES ($1) ON CONFLICT DO NOTHING', [word]); await audit(db, me(r), 'Omembe', `Dodana ključna beseda »${word}«`); return {};
  });
  app.delete('/api/mentions/keywords/:id', edit, async (r) => { const x = (await db.query('DELETE FROM mention_keywords WHERE id = $1 RETURNING word', [idOf(r)])).rows[0]; if (x) await audit(db, me(r), 'Omembe', `Izbrisana ključna beseda »${x.word}«`); return {}; });
  app.post('/api/mentions/sources', edit, async (r) => {
    const { url } = z.object({ url: z.url().max(500) }).parse(r.body);
    if ((await db.query('SELECT count(*)::int AS n FROM mention_sources')).rows[0]!.n >= 30) throw new AppError(409, 'Največ 30 virov.');
    let title: string;
    try { title = parseFeed(await readFeed(url)).title || new URL(url).hostname; } catch (e) { throw e instanceof AppError ? e : new AppError(502, 'Vira ni bilo mogoče prebrati.'); }
    await db.query('INSERT INTO mention_sources (name, url, last_ok) VALUES ($1,$2,now()) ON CONFLICT (url) DO NOTHING', [title, url]); await audit(db, me(r), 'Omembe', `Dodan vir »${title}«`); return { title };
  });
  app.delete('/api/mentions/sources/:id', edit, async (r) => { const x = (await db.query('DELETE FROM mention_sources WHERE id = $1 RETURNING name', [idOf(r)])).rows[0]; if (x) await audit(db, me(r), 'Omembe', `Izbrisan vir »${x.name}« in njegove omembe`); return {}; });
}

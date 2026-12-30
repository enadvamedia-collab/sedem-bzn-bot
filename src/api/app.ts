import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { audit } from '../core/audit.js';
import { SCOPES } from '../core/config.js';
import type { FetchText } from '../core/mentions.js';
import { registerModules } from './modules.js';
import { DUMMY_HASH, decrypt, encrypt, hashPassword, randomToken, sha256, verifyPassword } from '../core/crypto.js';
import { AppError, notFound } from '../core/errors.js';
import { enrich, ingest, maxLength, resolveUnknown, send, suggest, type Ctx } from '../core/inbox.js';
import { erasePerson, runRetention } from '../core/retention.js';
import { signWebhookBody, verifySubscriptionChallenge, verifyWebhookSignature } from '../meta/signature.js';
import { parseWebhook } from '../meta/webhook.js';

type Role = 'viewer' | 'editor' | 'owner';
interface User { id: string; name: string; username: string; role: Role; csrf: string }
declare module 'fastify' { interface FastifyRequest { user: User | null } }

const RANK: Record<Role, number> = { viewer: 0, editor: 1, owner: 2 };
const SESSION_MS = 12 * 3600_000;
const uuid = z.uuid();
const ADMIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../admin/dist');

export function buildApp(ctx: Ctx, readFeed?: FetchText): FastifyInstance {
  const { db, cfg } = ctx;
  const secure = cfg.APP_BASE_URL.startsWith('https://');
  const COOKIE = secure ? '__Host-sedem_bot' : 'sedem_bot';
  const app = Fastify({ bodyLimit: 1_000_000, trustProxy: 'loopback', logger: false });
  app.register(cookie);

  // Podpis se preverja na izvirnih bajtih, zato JSON razčlenimo sami.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    if (req.url.startsWith('/webhooks/')) return done(null, body);
    try { done(null, body.length ? JSON.parse(body.toString('utf8')) : {}); } catch { done(new AppError(400, 'Neveljavna zahteva.')); }
  });

  app.addHook('onRequest', async (_req, reply) => {
    reply.headers({
      'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; font-src 'self' data:; img-src 'self' data: blob: https://*.fbcdn.net https://*.fbsbx.com https://*.cdninstagram.com; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      ...(secure ? { 'strict-transport-security': 'max-age=31536000' } : {})
    });
  });
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'Preverite vnesene podatke.' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: 'Neveljavna zahteva.' });
    ctx.log('napaka', { path: req.url.split('?')[0], error: String(err?.message ?? err).slice(0, 200) });
    return reply.code(500).send({ error: 'Prišlo je do napake. Poskusite znova.' });
  });
  app.decorateRequest('user', null);

  // ── Meta ────────────────────────────────────────────────────────────────
  app.get('/webhooks/meta', async (req, reply) => {
    const r = verifySubscriptionChallenge(req.query as Record<string, unknown>, cfg.verifyToken);
    return r.ok ? reply.type('text/plain').send(r.challenge) : reply.code(403).send();
  });
  const receive = async (raw: Buffer, signature: string | undefined) => {
    if (verifyWebhookSignature(raw, signature, cfg.metaAppSecret) !== 'valid') throw new AppError(403, 'Neveljaven podpis.');
    const { events, ignored } = parseWebhook(JSON.parse(raw.toString('utf8')));
    const fresh: string[] = [];
    // Napaka baze vrne 500, da Meta dostavo ponovi; že shranjeni dogodki se takrat preskočijo.
    for (const e of events) { const id = await ingest(ctx, e); if (id) fresh.push(id); }
    if (ignored) ctx.log('prezrti dogodki', { ignored });
    return fresh;
  };
  const later = async (ids: string[]) => { for (const id of ids) await enrich(ctx, id).catch((e) => ctx.log('dopolnitev ni uspela', { error: String(e?.message ?? e).slice(0, 120) })); };
  app.post('/webhooks/meta', async (req, reply) => {
    const ids = await receive(req.body as Buffer, req.headers['x-hub-signature-256'] as string | undefined);
    void later(ids);
    return reply.send('EVENT_RECEIVED');
  });
  app.get('/health', async () => { await db.query('SELECT 1'); return { ok: true, mode: cfg.APP_MODE }; });

  // ── Prijava ─────────────────────────────────────────────────────────────
  const attempts = new Map<string, { n: number; until: number }>();
  const readUser = async (req: FastifyRequest): Promise<User | null> => {
    const t = req.cookies[COOKIE];
    if (!t || t.length > 100) return null;
    const r = (await db.query(`SELECT u.id, u.display_name AS name, u.username, u.role, s.csrf_token AS csrf FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT u.disabled`, [sha256(t)])).rows[0];
    return (r as User | undefined) ?? null;
  };
  const need = (role: Role) => async (req: FastifyRequest) => {
    req.user = await readUser(req);
    if (!req.user) throw new AppError(401, 'Prijavite se.');
    if (RANK[req.user.role] < RANK[role]) throw new AppError(403, 'Za to dejanje nimate pravic.');
    if (req.method !== 'GET') {
      const a = Buffer.from(String(req.headers['x-csrf-token'] ?? '')), b = Buffer.from(req.user.csrf);
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError(403, 'Seja je potekla. Osvežite stran.');
    }
  };
  const view = { preHandler: need('viewer') }, edit = { preHandler: need('editor') }, own = { preHandler: need('owner') };
  const idOf = (req: FastifyRequest) => uuid.parse((req.params as { id: string }).id);
  const publicUser = (u: User) => ({ name: u.name, username: u.username, role: u.role, csrf: u.csrf });

  app.get('/api/me', async (req) => ({ brand: cfg.BRAND_NAME, mode: cfg.APP_MODE, user: await readUser(req).then((u) => (u ? publicUser(u) : null)) }));
  app.post('/api/login', async (req, reply) => {
    const b = z.object({ username: z.string().max(64), password: z.string().max(200) }).parse(req.body);
    const username = b.username.trim().toLowerCase(), key = `${username}|${req.ip}`, now = Date.now();
    if (attempts.size > 5000) attempts.clear();
    const a = attempts.get(key);
    if (a && a.until > now && a.n >= 5) throw new AppError(429, 'Preveč poskusov. Poskusite znova čez 15 minut.');
    const u = (await db.query('SELECT * FROM users WHERE username = $1', [username])).rows[0];
    const ok = await verifyPassword(b.password, u?.password_hash ?? DUMMY_HASH);
    if (!u || !ok || u.disabled) {
      attempts.set(key, a && a.until > now ? { n: a.n + 1, until: a.until } : { n: 1, until: now + 900_000 });
      throw new AppError(401, 'Napačno uporabniško ime ali geslo.');
    }
    attempts.delete(key);
    const token = randomToken(), csrf = randomToken(24);
    await db.query('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES ($1,$2,$3,$4)', [sha256(token), u.id, csrf, new Date(now + SESSION_MS)]);
    await audit(db, u.display_name, 'Prijava', 'Prijava v aplikacijo');
    // Lax: povratek s Facebooka po povezavi strani mora ohraniti sejo. Spremembe ščiti žeton CSRF.
    reply.setCookie(COOKIE, token, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: SESSION_MS / 1000 });
    return { user: publicUser({ id: u.id, name: u.display_name, username: u.username, role: u.role, csrf }) };
  });
  app.post('/api/logout', view, async (req, reply) => {
    await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(req.cookies[COOKIE]!)]);
    reply.clearCookie(COOKIE, { path: '/', secure });
    return {};
  });

  // ── Pregled in pogovori ─────────────────────────────────────────────────
  app.get('/api/summary', view, async () => {
    const n = (await db.query(`SELECT
      (SELECT count(*) FROM conversations WHERE status = 'waiting')::int AS waiting,
      (SELECT count(*) FROM messages WHERE direction = 'in' AND created_at > now() - interval '7 days')::int AS received,
      (SELECT count(*) FROM messages WHERE direction = 'out' AND state = 'sent' AND created_at > now() - interval '7 days')::int AS sent,
      (SELECT count(*) FROM messages WHERE state = 'unknown')::int AS unknown,
      (SELECT count(*) FROM posts p WHERE NOT EXISTS (SELECT 1 FROM post_targets t WHERE t.post_id = p.id) AND NOT (p.status = 'approved' AND COALESCE(p.publish_at > now() - interval '60 minutes', false)))::int AS drafts,
      (SELECT count(*) FROM posts p WHERE p.status = 'approved' AND p.publish_at > now())::int AS scheduled,
      (SELECT count(*) FROM post_targets WHERE state = 'unknown')::int AS posts_unknown,
      (SELECT count(DISTINCT post_id) FROM post_targets WHERE state = 'published' AND published_at > now() - interval '30 days')::int AS published,
      (SELECT count(*) FROM mentions WHERE NOT done)::int AS mentions_open,
      (SELECT count(*) FROM mentions WHERE published_at > now() - interval '7 days')::int AS mentions_week,
      EXISTS (SELECT 1 FROM ad_connections) AS ads,
      (SELECT round(extract(epoch FROM percentile_cont(0.5) WITHIN GROUP (ORDER BY o.created_at - i.created_at)) / 60)::int
        FROM messages o JOIN messages i ON i.id = o.reply_to WHERE o.state = 'sent' AND o.created_at > now() - interval '7 days') AS median_minutes`)).rows[0]!;
    const connection = (await db.query('SELECT page_name, ig_username FROM connections LIMIT 1')).rows[0] ?? null;
    const recent = (await db.query('SELECT id::int, at, actor, area, action FROM audit_log ORDER BY id DESC LIMIT 6')).rows;
    return { ...n, connection, recent };
  });
  const LIST = `SELECT c.id, c.platform, c.kind, c.status, c.last_message_at, p.name, p.username, p.avatar_url, l.body AS last_body, l.direction AS last_direction, l.has_attachment AS last_attachment
    FROM conversations c
    LEFT JOIN LATERAL (SELECT body, direction, has_attachment FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1) l ON true
    LEFT JOIN LATERAL (SELECT ct.name, ct.username, ct.avatar_url FROM messages m JOIN contacts ct ON ct.id = m.contact_id WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1) p ON true`;
  app.get('/api/conversations', view, async (req) => {
    const q = z.object({ status: z.enum(['all', 'waiting', 'answered']).default('all'), search: z.string().max(100).default('') }).parse(req.query);
    return (await db.query(`${LIST} WHERE ($1 = 'all' OR c.status = $1 OR ($1 = 'answered' AND c.status = 'closed')) AND ($2 = '' OR position(lower($2) IN lower(coalesce(p.name,'') || ' ' || coalesce(p.username,''))) > 0
      OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND position(lower($2) IN lower(m.body)) > 0)) ORDER BY c.last_message_at DESC LIMIT 100`, [q.status, q.search.trim()])).rows;
  });
  app.get('/api/conversations/:id', view, async (req) => {
    const id = idOf(req);
    const c = (await db.query(`SELECT c.id, c.platform, c.kind, c.status, c.post_text, c.post_url, n.page_name FROM conversations c JOIN connections n ON n.id = c.connection_id WHERE c.id = $1`, [id])).rows[0];
    if (!c) throw notFound('Pogovor');
    const messages = (await db.query(`SELECT m.id, m.direction, m.body, m.has_attachment, m.deleted, m.state, m.error, m.created_at, m.contact_id, ct.name, ct.username, ct.avatar_url, u.display_name AS sent_by
      FROM messages m LEFT JOIN contacts ct ON ct.id = m.contact_id LEFT JOIN users u ON u.id = m.sent_by WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id`, [id])).rows;
    const last = [...messages].reverse().find((m) => !m.deleted && m.state !== 'failed');
    const suggestion = last?.direction === 'in' ? (await db.query('SELECT body, confidence, note, sources, provider FROM suggestions WHERE message_id = $1 AND NOT dismissed', [last.id])).rows[0] ?? null : null;
    const lastIn = [...messages].reverse().find((m) => m.direction === 'in' && !m.deleted);
    const windowEnds = c.kind === 'dm' && lastIn ? new Date(new Date(lastIn.created_at).getTime() + 86_400_000) : null;
    return { ...c, messages, suggestion, windowEnds, maxLength: maxLength(c.platform, c.kind) };
  });
  app.post('/api/conversations/:id/send', edit, async (req) => {
    const b = z.object({ text: z.string().max(10_000), requestId: uuid }).parse(req.body);
    return { state: await send(ctx, req.user!, idOf(req), b.text, b.requestId) };
  });
  app.post('/api/conversations/:id/suggest', edit, async (req) => {
    let ok = false;
    try { ok = await suggest(ctx, idOf(req)); } catch (e) { if (e instanceof AppError) throw e; ctx.log('predlog ni uspel', { error: String((e as Error).message).slice(0, 120) }); throw new AppError(502, 'Predloga trenutno ni mogoče pripraviti. Odgovor lahko napišete sami.'); }
    if (!ok) throw new AppError(409, 'Zadnje sporočilo ne potrebuje predloga.');
    return {};
  });
  app.post('/api/conversations/:id/dismiss', edit, async (req) => { await db.query('UPDATE suggestions SET dismissed = true WHERE message_id IN (SELECT id FROM messages WHERE conversation_id = $1)', [idOf(req)]); return {}; });
  app.post('/api/conversations/:id/status', edit, async (req) => {
    const { status } = z.object({ status: z.enum(['closed', 'waiting']) }).parse(req.body);
    if (!(await db.query('UPDATE conversations SET status = $2 WHERE id = $1 RETURNING id', [idOf(req), status])).rows.length) throw notFound('Pogovor');
    await audit(db, req.user!.name, 'Sporočila', status === 'closed' ? 'Pogovor zaključen brez odgovora' : 'Pogovor znova odprt');
    return {};
  });
  app.post('/api/messages/:id/resolve', edit, async (req) => { await resolveUnknown(ctx, req.user!, idOf(req), z.object({ sent: z.boolean() }).parse(req.body).sent); return {}; });
  app.delete('/api/contacts/:id', own, async (req) => { await erasePerson(db, req.user!.name, idOf(req)); return {}; });

  // ── Znanje in pravila ───────────────────────────────────────────────────
  const Know = z.object({ title: z.string().trim().min(1).max(120), section: z.string().trim().max(120).default(''), body: z.string().trim().min(1).max(3000) });
  app.get('/api/knowledge', view, async () => ({
    items: (await db.query('SELECT id, title, section, body, active, updated_at FROM knowledge ORDER BY title, section')).rows,
    rules: (await db.query('SELECT id, body, active FROM rules ORDER BY created_at')).rows
  }));
  app.post('/api/knowledge', edit, async (req) => {
    const b = Know.parse(req.body);
    await db.query('INSERT INTO knowledge (title, section, body) VALUES ($1,$2,$3)', [b.title, b.section, b.body]);
    await audit(db, req.user!.name, 'Znanje', `Dodan podatek »${b.title}«`); return {};
  });
  app.put('/api/knowledge/:id', edit, async (req) => {
    const b = Know.extend({ active: z.boolean() }).parse(req.body);
    const old = (await db.query('SELECT active FROM knowledge WHERE id = $1', [idOf(req)])).rows[0];
    if (!old) throw notFound('Podatek');
    await db.query('UPDATE knowledge SET title=$2, section=$3, body=$4, active=$5, updated_at=now() WHERE id=$1', [idOf(req), b.title, b.section, b.body, b.active]);
    await audit(db, req.user!.name, 'Znanje', `${old.active === b.active ? 'Spremenjen' : b.active ? 'Vrnjen' : 'Umaknjen'} podatek »${b.title}«`); return {};
  });
  app.delete('/api/knowledge/:id', edit, async (req) => {
    const r = (await db.query('DELETE FROM knowledge WHERE id = $1 RETURNING title', [idOf(req)])).rows[0];
    if (r) await audit(db, req.user!.name, 'Znanje', `Izbrisan podatek »${r.title}«`); return {};
  });
  app.post('/api/rules', edit, async (req) => { const b = z.object({ body: z.string().trim().min(3).max(500) }).parse(req.body); await db.query('INSERT INTO rules (body) VALUES ($1)', [b.body]); await audit(db, req.user!.name, 'Znanje', 'Dodano pravilo'); return {}; });
  app.put('/api/rules/:id', edit, async (req) => { const b = z.object({ active: z.boolean() }).parse(req.body); await db.query('UPDATE rules SET active = $2 WHERE id = $1', [idOf(req), b.active]); await audit(db, req.user!.name, 'Znanje', b.active ? 'Vklopljeno pravilo' : 'Izklopljeno pravilo'); return {}; });
  app.delete('/api/rules/:id', edit, async (req) => { await db.query('DELETE FROM rules WHERE id = $1', [idOf(req)]); await audit(db, req.user!.name, 'Znanje', 'Izbrisano pravilo'); return {}; });
  app.post('/api/lab', edit, async (req) => {
    const b = z.object({ text: z.string().trim().min(2).max(1000), kind: z.enum(['comment', 'dm']) }).parse(req.body);
    const [k, r] = await Promise.all([db.query('SELECT id, title, section, body FROM knowledge WHERE active ORDER BY updated_at DESC LIMIT 300'), db.query('SELECT body FROM rules WHERE active ORDER BY created_at')]);
    try { return await ctx.ai.suggest({ kind: b.kind, thread: [{ from: 'oseba', text: b.text }], knowledge: k.rows as any, rules: r.rows.map((x) => x.body) }); }
    catch (e) { ctx.log('preizkus ni uspel', { error: String((e as Error).message).slice(0, 120) }); throw new AppError(502, 'Predloga trenutno ni mogoče pripraviti.'); }
  });

  app.get('/api/audit', view, async (req) => {
    const q = z.object({ area: z.string().max(20).default('') }).parse(req.query);
    return (await db.query(`SELECT id::int, at, actor, area, action FROM audit_log WHERE $1 = '' OR area = $1 ORDER BY id DESC LIMIT 200`, [q.area])).rows;
  });

  // ── Nastavitve ──────────────────────────────────────────────────────────
  app.get('/api/settings', own, async () => ({
    connections: (await db.query('SELECT id, page_name, ig_username, connected_at FROM connections ORDER BY connected_at')).rows,
    ads: (await db.query('SELECT name, currency, expires_at, connected_at FROM ad_connections LIMIT 1')).rows[0] ?? null,
    users: (await db.query('SELECT id, username, display_name, role, disabled FROM users ORDER BY username')).rows,
    retention: { months: cfg.RETENTION_MONTHS, profileDays: cfg.PROFILE_RETENTION_DAYS, last: (await db.query(`SELECT last_run, detail FROM job_runs WHERE name = 'retention'`)).rows[0] ?? null },
    ai: cfg.AI_PROVIDER, webhookUrl: `${cfg.APP_BASE_URL}/webhooks/meta`
  }));
  app.post('/api/settings/retention', own, async (req) => { const r = await runRetention(db, cfg); await audit(db, req.user!.name, 'Zasebnost', 'Ročno zagnano brisanje starih podatkov'); return r; });
  app.post('/api/users', own, async (req) => {
    const b = z.object({ username: z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,64}$/), displayName: z.string().trim().min(1).max(80), password: z.string().max(200), role: z.enum(['viewer', 'editor', 'owner']) }).parse(req.body);
    const r = await db.query('INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT (username) DO NOTHING RETURNING id', [b.username, b.displayName, await hashPassword(b.password), b.role]);
    if (!r.rows.length) throw new AppError(409, 'To uporabniško ime že obstaja.');
    await audit(db, req.user!.name, 'Nastavitve', `Dodan uporabnik ${b.username}`); return {};
  });
  app.put('/api/users/:id/name', own, async (req) => {
    const { displayName } = z.object({ displayName: z.string().trim().min(1).max(80) }).parse(req.body), id = idOf(req);
    await db.tx(async (q) => {
      const old = (await q.query('SELECT display_name FROM users WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!old) throw notFound('Uporabnik');
      await q.query('UPDATE users SET display_name = $2 WHERE id = $1', [id, displayName]);
      // Staro ime izgine tudi iz dnevnika, razen če ga ima še kdo in zapisov ne bi ločili.
      if (!(await q.query('SELECT 1 FROM users WHERE display_name = $1', [old.display_name])).rows.length) await q.query('UPDATE audit_log SET actor = $2 WHERE actor = $1', [old.display_name, displayName]);
      await audit(q, id === req.user!.id ? displayName : req.user!.name, 'Nastavitve', 'Spremenjeno prikazno ime uporabnika');
    });
    return {};
  });
  app.post('/api/users/:id/disabled', own, async (req) => {
    const { disabled } = z.object({ disabled: z.boolean() }).parse(req.body), id = idOf(req);
    if (id === req.user!.id) throw new AppError(409, 'Svojega računa ne morete onemogočiti.');
    const u = (await db.query('UPDATE users SET disabled = $2 WHERE id = $1 RETURNING username', [id, disabled])).rows[0];
    if (!u) throw notFound('Uporabnik');
    if (disabled) await db.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    await audit(db, req.user!.name, 'Nastavitve', `${disabled ? 'Onemogočen' : 'Omogočen'} uporabnik ${u.username}`); return {};
  });

  registerModules(app, ctx, { view, edit, own }, readFeed);

  // Povezava strani: prijava s Facebookom → izbira strani → naročnina na dogodke.
  app.post('/api/meta/start', own, async (req) => {
    const b = z.object({ purpose: z.enum(['page', 'ads']).default('page'), instagram: z.boolean().default(false), portfolio: z.boolean().default(false) }).parse(req.body ?? {});
    const scopes = b.purpose === 'ads' ? SCOPES.ads : [...SCOPES.page, ...(b.instagram ? SCOPES.instagram : []), ...(b.portfolio ? SCOPES.portfolio : [])];
    const state = randomToken();
    await db.query('DELETE FROM oauth_states WHERE user_id = $1', [req.user!.id]);
    await db.query('INSERT INTO oauth_states (state_hash, user_id, expires_at, purpose) VALUES ($1,$2,$3,$4)', [sha256(state), req.user!.id, new Date(Date.now() + 900_000), b.purpose]);
    return { url: ctx.meta.loginUrl(state, scopes) };
  });
  app.get('/api/meta/callback', async (req, reply) => {
    const q = z.object({ code: z.string().max(3000).optional(), state: z.string().max(200).optional() }).parse(req.query);
    const user = await readUser(req);
    const back = (r: string) => reply.redirect(`/#/nastavitve/${r}`);
    if (!user || user.role !== 'owner' || !q.state) return back('napaka');
    const s = (await db.query('SELECT state_hash, purpose FROM oauth_states WHERE state_hash = $1 AND user_id = $2 AND expires_at > now() AND user_token_enc IS NULL', [sha256(q.state), user.id])).rows[0];
    if (!s) return back('napaka');
    if (!q.code) { await db.query('DELETE FROM oauth_states WHERE state_hash = $1', [s.state_hash]); return back('preklicano'); }
    try {
      const t = await ctx.meta.exchangeCode(q.code);
      await db.query('UPDATE oauth_states SET user_token_enc = $2, token_expires_at = $3 WHERE state_hash = $1', [s.state_hash, encrypt(t.token, cfg.encryptionKey), t.expiresAt]);
      return back(s.purpose === 'ads' ? 'oglasi' : 'izbira');
    }
    catch (e) { ctx.log('prijava Meta ni uspela', { error: String((e as Error).message).slice(0, 120) }); return back('napaka'); }
  });
  const pending = async (userId: string, purpose: 'page' | 'ads') => {
    const s = (await db.query('SELECT user_token_enc, token_expires_at FROM oauth_states WHERE user_id = $1 AND purpose = $2 AND expires_at > now() AND user_token_enc IS NOT NULL', [userId, purpose])).rows[0];
    if (!s) throw new AppError(409, 'Prijava s Facebookom je potekla. Začnite znova.');
    return s;
  };
  const pendingAds = async (userId: string) => {
    const s = await pending(userId, 'ads');
    try { return { s, accounts: await ctx.meta.adAccounts(decrypt(s.user_token_enc, cfg.encryptionKey)) }; } catch { throw new AppError(502, 'Seznama oglasnih računov ni bilo mogoče prebrati.'); }
  };
  app.get('/api/meta/ad-accounts', own, async (req) => (await pendingAds(req.user!.id)).accounts);
  app.post('/api/meta/ad-accounts', own, async (req) => {
    const { id } = z.object({ id: z.string().max(40) }).parse(req.body), { s, accounts } = await pendingAds(req.user!.id), a = accounts.find((x) => x.id === id);
    if (!a) throw notFound('Oglasni račun');
    await db.tx(async (q) => {
      await q.query('DELETE FROM ad_connections'); // v tej različici en račun
      await q.query('INSERT INTO ad_connections (account_id, name, currency, user_token_enc, expires_at) VALUES ($1,$2,$3,$4,$5)', [a.id, a.name, a.currency, s.user_token_enc, s.token_expires_at]);
      await q.query('DELETE FROM oauth_states WHERE user_id = $1', [req.user!.id]);
      await audit(q, req.user!.name, 'Oglasi', `Povezan oglasni račun »${a.name}«, samo za branje`);
    });
    return {};
  });
  const pendingPages = async (userId: string) => {
    const s = await pending(userId, 'page');
    try { return await ctx.meta.pages(decrypt(s.user_token_enc, cfg.encryptionKey)); } catch { throw new AppError(502, 'Seznama strani ni bilo mogoče prebrati.'); }
  };
  app.get('/api/meta/pages', own, async (req) => (await pendingPages(req.user!.id)).map(({ id, name, igUsername }) => ({ id, name, igUsername })));
  app.post('/api/meta/connect', own, async (req) => {
    const { pageId } = z.object({ pageId: z.string().max(100) }).parse(req.body);
    const p = (await pendingPages(req.user!.id)).find((x) => x.id === pageId);
    if (!p) throw notFound('Stran');
    try { await ctx.meta.subscribe(p); } catch (e) { throw new AppError(502, `Strani ni bilo mogoče povezati. ${(e as Error).message}`); }
    await db.tx(async (q) => {
      await q.query(`INSERT INTO connections (page_id, page_name, page_token_enc, ig_id, ig_username) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (page_id) DO UPDATE SET page_name = EXCLUDED.page_name, page_token_enc = EXCLUDED.page_token_enc, ig_id = EXCLUDED.ig_id, ig_username = EXCLUDED.ig_username, connected_at = now()`,
        [p.id, p.name, encrypt(p.token, cfg.encryptionKey), p.igId, p.igUsername]);
      await q.query('DELETE FROM oauth_states WHERE user_id = $1', [req.user!.id]); // uporabniškega žetona ne hranimo
      await audit(q, req.user!.name, 'Nastavitve', `Povezana stran »${p.name}«`);
    });
    return {};
  });
  app.delete('/api/meta/connections/:id', own, async (req) => {
    const c = (await db.query('SELECT * FROM connections WHERE id = $1', [idOf(req)])).rows[0];
    if (!c) throw notFound('Povezava');
    await ctx.meta.unsubscribe(c.page_id, decrypt(c.page_token_enc, cfg.encryptionKey)).catch(() => ctx.log('odjava naročnine ni uspela'));
    await db.query('DELETE FROM connections WHERE id = $1', [c.id]); // izbriše tudi pogovore te strani
    await audit(db, req.user!.name, 'Nastavitve', `Odstranjena stran »${c.page_name}« in njeni pogovori`); return {};
  });

  if (cfg.APP_MODE === 'demo') {
    // Izmišljeno sporočilo gre po isti poti kot pravo: podpis, razčlenitev, shranjevanje.
    app.post('/api/demo/incoming', edit, async (req) => {
      const b = z.object({ platform: z.enum(['facebook', 'instagram']), kind: z.enum(['comment', 'dm']), name: z.string().trim().min(1).max(60), text: z.string().trim().min(1).max(1000) }).parse(req.body);
      const c = (await db.query('SELECT page_id, ig_id FROM connections ORDER BY connected_at LIMIT 1')).rows[0];
      if (!c) throw new AppError(409, 'Najprej povežite demo stran v Nastavitvah.');
      const acc = b.platform === 'facebook' ? c.page_id : c.ig_id, person = `demo-${sha256(b.name).slice(0, 12)}`, eid = `demo-${randomToken(9)}`, t = Math.floor(Date.now() / 1000);
      const entry = b.kind === 'dm' ? { id: acc, messaging: [{ sender: { id: person }, recipient: { id: acc }, timestamp: t * 1000, message: { mid: eid, text: b.text } }] }
        : b.platform === 'facebook' ? { id: acc, time: t, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: eid, post_id: 'demo-post', parent_id: 'demo-post', from: { id: person, name: b.name }, message: b.text, created_time: t } }] }
        : { id: acc, time: t, changes: [{ field: 'comments', value: { id: eid, text: b.text, from: { id: person, username: b.name }, media: { id: 'demo-media' } } }] };
      const raw = Buffer.from(JSON.stringify({ object: b.platform === 'facebook' ? 'page' : 'instagram', entry: [entry] }));
      const ids = await receive(raw, signWebhookBody(raw, cfg.metaAppSecret));
      if (b.kind === 'dm') await db.query('UPDATE contacts SET name = $2 WHERE external_id = $1 AND name IS NULL', [person, b.name]);
      await later(ids);
      return {};
    });
  }

  if (existsSync(ADMIN)) app.register(fastifyStatic, { root: ADMIN, wildcard: false });
  app.setNotFoundHandler((req, reply) => {
    if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/webhooks/') && existsSync(path.join(ADMIN, 'index.html')) && !path.extname(req.url.split('?')[0]!)) return reply.sendFile('index.html');
    return reply.code(404).send({ error: 'Ne obstaja.' });
  });
  return app;
}

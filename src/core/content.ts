import { audit } from './audit.js';
import { decrypt } from './crypto.js';
import { AppError, notFound } from './errors.js';
import type { Ctx } from './inbox.js';

export type Net = 'facebook' | 'instagram';
const NAME: Record<Net, string> = { facebook: 'Facebook', instagram: 'Instagram' };
export interface PostInput { body: string; networks: Net[]; image?: string | null }

/** Sliko pretvori v JPEG že brskalnik; tukaj preverimo, da res je JPEG in da ni prevelika. */
export function readJpeg(b64: string): Buffer {
  const b = Buffer.from(b64, 'base64');
  if (b.length < 100 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw new AppError(400, 'Slika ni veljavna.');
  if (b.length > 4_000_000) throw new AppError(400, 'Slika je prevelika (največ 4 MB).');
  return b;
}
function check(p: PostInput, hasImage: boolean, ig: boolean) {
  if (!p.networks.length) throw new AppError(400, 'Izberite vsaj eno omrežje.');
  if (p.networks.includes('instagram')) {
    if (!ig) throw new AppError(409, 'Stran nima povezanega Instagrama.');
    if (!hasImage) throw new AppError(400, 'Instagram zahteva sliko.');
    if (p.body.length > 2200) throw new AppError(400, 'Za Instagram je besedilo predolgo (največ 2200 znakov).');
  }
  if (!p.body.trim() && !hasImage) throw new AppError(400, 'Napišite besedilo ali dodajte sliko.');
}

export async function createPost(ctx: Ctx, actor: string, p: PostInput): Promise<string> {
  const c = (await ctx.db.query('SELECT id, ig_id FROM connections ORDER BY connected_at LIMIT 1')).rows[0];
  if (!c) throw new AppError(409, 'Najprej povežite stran v Nastavitvah.');
  const image = p.image ? readJpeg(p.image) : null;
  check(p, !!image, !!c.ig_id);
  const id = (await ctx.db.query('INSERT INTO posts (connection_id, body, image, networks, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id', [c.id, p.body.trim(), image, p.networks, actor])).rows[0]!.id;
  await audit(ctx.db, actor, 'Objave', 'Ustvarjen osnutek objave');
  return id;
}

/** Sprememba vsebine po potrditvi vrne objavo v osnutek. Po začetku objave se vsebina ne spreminja več. */
export async function updatePost(ctx: Ctx, actor: string, id: string, p: PostInput): Promise<void> {
  await ctx.db.tx(async (q) => {
    const x = (await q.query('SELECT p.image IS NOT NULL AS has_image, c.ig_id FROM posts p JOIN connections c ON c.id = p.connection_id WHERE p.id = $1 FOR UPDATE OF p', [id])).rows[0];
    if (!x) throw notFound('Objava');
    if ((await q.query(`SELECT 1 FROM post_targets WHERE post_id = $1 AND state <> 'failed'`, [id])).rows.length) throw new AppError(409, 'Objava je že poslana in je ni več mogoče spreminjati.');
    const image = p.image ? readJpeg(p.image) : null;
    check(p, p.image === undefined ? x.has_image : !!image, !!x.ig_id);
    await q.query(`UPDATE posts SET body = $2, networks = $3, status = 'draft', approved_by = NULL, updated_at = now()${p.image === undefined ? '' : ', image = $4, image_key = gen_random_uuid()'} WHERE id = $1`, p.image === undefined ? [id, p.body.trim(), p.networks] : [id, p.body.trim(), p.networks, image]);
    await audit(q, actor, 'Objave', 'Spremenjen osnutek objave');
  });
}
export async function approvePost(ctx: Ctx, actor: string, id: string): Promise<void> {
  if (!(await ctx.db.query(`UPDATE posts SET status = 'approved', approved_by = $2 WHERE id = $1 RETURNING id`, [id, actor])).rows.length) throw notFound('Objava');
  await audit(ctx.db, actor, 'Objave', 'Potrjena objava');
}

export async function publishPost(ctx: Ctx, actor: string, id: string): Promise<Record<string, string>> {
  const job = await ctx.db.tx(async (q) => {
    const p = (await q.query('SELECT p.*, c.page_id, c.ig_id, c.page_token_enc FROM posts p JOIN connections c ON c.id = p.connection_id WHERE p.id = $1 FOR UPDATE OF p', [id])).rows[0];
    if (!p) throw notFound('Objava');
    if (p.status !== 'approved') throw new AppError(409, 'Objavo mora najprej nekdo potrditi.');
    await q.query(`UPDATE post_targets SET state = 'unknown' WHERE post_id = $1 AND state = 'publishing' AND started_at < now() - interval '3 minutes'`, [id]);
    const go: Net[] = [];
    // Rezervacija: isto omrežje se nikoli ne objavi dvakrat; ponovi se samo zanesljivo zavrnjeno.
    for (const n of p.networks as Net[]) if ((await q.query(`INSERT INTO post_targets (post_id, platform, state) VALUES ($1,$2,'publishing') ON CONFLICT (post_id, platform) DO UPDATE SET state = 'publishing', error = NULL, started_at = now() WHERE post_targets.state = 'failed' RETURNING platform`, [id, n])).rows.length) go.push(n);
    if (!go.length) throw new AppError(409, 'Objava je že poslana ali njen izid še ni preverjen.');
    return { p, go };
  });
  const token = decrypt(job.p.page_token_enc, ctx.cfg.encryptionKey), out: Record<string, string> = {};
  const imageUrl = job.p.image ? `${ctx.cfg.APP_BASE_URL}/media/${job.p.image_key}.jpg` : null;
  await Promise.all(job.go.map(async (n) => {
    const r = await ctx.meta.publish({ platform: n, accountId: n === 'facebook' ? job.p.page_id : job.p.ig_id, token, text: job.p.body, imageUrl }).catch(() => ({ kind: 'unknown' as const }));
    const state = r.kind === 'sent' ? 'published' : r.kind;
    await ctx.db.query(`UPDATE post_targets SET state = $3, external_id = $4, error = $5, published_at = CASE WHEN $3 = 'published' THEN now() END WHERE post_id = $1 AND platform = $2`, [id, n, state, r.kind === 'sent' ? r.id : null, r.kind === 'failed' ? r.reason : null]);
    await audit(ctx.db, actor, 'Objave', state === 'published' ? `Objavljeno na ${NAME[n]}` : state === 'failed' ? `Objava na ${NAME[n]} ni uspela` : `Izid objave na ${NAME[n]} ni znan`);
    out[n] = state;
  }));
  return out;
}
export async function resolvePost(ctx: Ctx, actor: string, id: string, platform: Net, published: boolean): Promise<void> {
  if (!(await ctx.db.query(`UPDATE post_targets SET state = $3, error = $4, published_at = CASE WHEN $3 = 'published' THEN started_at END WHERE post_id = $1 AND platform = $2 AND state = 'unknown' RETURNING post_id`, [id, platform, published ? 'published' : 'failed', published ? null : 'Preverjeno: ni bilo objavljeno.'])).rows.length) throw notFound('Objava');
  await audit(ctx.db, actor, 'Objave', published ? `Potrjeno, da je objava na ${NAME[platform]}` : `Potrjeno, da objave na ${NAME[platform]} ni`);
}
export async function refreshMetrics(ctx: Ctx): Promise<{ updated: number; failed: number }> {
  const rows = (await ctx.db.query(`SELECT t.post_id, t.platform, t.external_id, c.page_token_enc FROM post_targets t JOIN posts p ON p.id = t.post_id JOIN connections c ON c.id = p.connection_id
    WHERE t.state = 'published' AND t.external_id IS NOT NULL ORDER BY t.published_at DESC LIMIT 25`)).rows;
  let updated = 0, failed = 0;
  for (const r of rows) {
    try {
      const m = await ctx.meta.metrics(r.platform, r.external_id, decrypt(r.page_token_enc, ctx.cfg.encryptionKey));
      await ctx.db.query('UPDATE post_targets SET metrics = $3::jsonb, metrics_at = now(), url = COALESCE($4, url) WHERE post_id = $1 AND platform = $2', [r.post_id, r.platform, JSON.stringify(m.metrics), m.url]); updated++;
    } catch (e) { failed++; ctx.log('statistika ni uspela', { error: (e as Error).message.slice(0, 120) }); }
  }
  return { updated, failed };
}

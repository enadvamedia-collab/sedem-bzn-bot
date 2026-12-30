import { audit } from './audit.js';
import { readJpeg } from './content.js';
import { decrypt } from './crypto.js';
import { AppError, notFound } from './errors.js';
import type { Ctx } from './inbox.js';

export interface AdDraft {
  name: string; kind: 'new' | 'post'; body: string; headline: string; link?: string | null; image?: string | null; postId?: string | null;
  countries: string[]; ageMin: number; ageMax: number; instagram: boolean; payor: string; beneficiary: string; budget: number; startAt: string | null; endAt: string;
}
const DAY = 86_400_000;
/** Te valute pri Meti nimajo stotinov. */
const WHOLE = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
export const minor = (amount: number, currency: string) => Math.round(amount * (WHOLE.has(currency) ? 1 : 100));
export const major = (amount: number, currency: string) => amount / (WHOLE.has(currency) ? 1 : 100);
const tagOf = (id: string) => `SB-${id.slice(0, 8)}`;

export async function adAccount(ctx: Ctx, accountId?: string) {
  const a = (await ctx.db.query('SELECT * FROM ad_connections WHERE $1::text IS NULL OR account_id = $1 LIMIT 1', [accountId ?? null])).rows[0];
  if (!a) throw new AppError(409, accountId ? 'Oglasni račun tega oglasa ni več povezan. Uredite ga v Ads Managerju.' : 'Najprej povežite oglasni račun v Nastavitvah.');
  return { id: a.account_id as string, currency: a.currency as string, token: decrypt(a.user_token_enc, ctx.cfg.encryptionKey) };
}
function checkTimes(startAt: Date | null, endAt: Date) {
  const from = startAt?.getTime() ?? Date.now();
  if (startAt && from < Date.now() + 5 * 60_000) throw new AppError(400, 'Začetek mora biti vsaj 5 minut v prihodnosti. Popravite čas ali izberite začetek takoj.');
  if (endAt.getTime() - from < DAY) throw new AppError(400, 'Oglas mora trajati vsaj 24 ur.');
  if (endAt.getTime() - from > 90 * DAY || from > Date.now() + 180 * DAY) throw new AppError(400, 'Oglas lahko traja največ 90 dni in se začne najpozneje čez pol leta.');
}
function checkBudget(ctx: Ctx, amount: number, currency: string) {
  if (!(minor(amount, currency) > 0)) throw new AppError(400, 'Vpišite proračun.');
  if (amount > ctx.cfg.AD_MAX_BUDGET) throw new AppError(400, `Proračun presega dovoljenih ${ctx.cfg.AD_MAX_BUDGET} ${currency} na oglas.`);
}

/** Vrednosti za bazo; id je podan pri urejanju. */
export async function saveAd(ctx: Ctx, actor: string, d: AdDraft, id?: string): Promise<string> {
  const acc = await adAccount(ctx), c = (await ctx.db.query('SELECT page_id, page_name, ig_id, page_token_enc FROM connections ORDER BY connected_at LIMIT 1')).rows[0];
  if (!c) throw new AppError(409, 'Najprej povežite stran v Nastavitvah.');
  const start = d.startAt ? new Date(d.startAt) : null, end = new Date(d.endAt);
  checkTimes(start, end); checkBudget(ctx, d.budget, acc.currency);
  if (d.ageMin > d.ageMax) throw new AppError(400, 'Najnižja starost je višja od najvišje.');
  if (d.instagram && !c.ig_id) throw new AppError(409, 'Stran nima povezanega Instagrama.');
  let postText: string | null = null;
  if (d.kind === 'post') {
    const p = (await ctx.meta.pagePosts(c.page_id, decrypt(c.page_token_enc, ctx.cfg.encryptionKey)).catch(() => { throw new AppError(502, 'Objav strani ni bilo mogoče prebrati.'); })).find((x) => x.id === d.postId);
    if (!p) throw new AppError(400, 'Izberite objavo.');
    postText = p.text;
  } else {
    if (!d.body.trim() || !d.headline.trim()) throw new AppError(400, 'Vpišite besedilo in naslov oglasa.');
    if (!d.link || !/^https:\/\//i.test(d.link)) throw new AppError(400, 'Povezava se mora začeti s https://.');
  }
  const image = d.kind === 'new' && d.image ? readJpeg(d.image) : null;
  return ctx.db.tx(async (q) => {
    const old = id ? (await q.query('SELECT state, image FROM ads WHERE id = $1 FOR UPDATE', [id])).rows[0] : null;
    if (id && !old) throw notFound('Oglas');
    if (old && !['draft', 'failed'].includes(old.state)) throw new AppError(409, 'Oglas je že poslan. Spremenite ga lahko v Ads Managerju.');
    const img = d.kind === 'post' ? null : image ?? old?.image ?? null;
    if (d.kind === 'new' && !img) throw new AppError(400, 'Dodajte sliko.');
    const v = [acc.id, acc.currency, c.page_id, c.page_name, d.name.trim(), d.kind, d.kind === 'new' ? d.body.trim() : '', d.kind === 'new' ? d.headline.trim() : '', d.kind === 'new' ? d.link : null, img, d.kind === 'post' ? d.postId : null, postText, d.countries, d.ageMin, d.ageMax, d.instagram, d.payor.trim(), d.beneficiary.trim(), minor(d.budget, acc.currency), start, end];
    const cols = ['account_id', 'currency', 'page_id', 'page_name', 'name', 'kind', 'body', 'headline', 'link', 'image', 'source_post_id', 'source_post_text', 'countries', 'age_min', 'age_max', 'instagram', 'payor', 'beneficiary', 'budget', 'start_at', 'end_at'];
    const out = old ? (await q.query(`UPDATE ads SET ${cols.map((k, n) => `${k} = $${n + 1}`).join(', ')}, state = 'draft', error = NULL, version = version + 1 WHERE id = $${cols.length + 1} RETURNING id`, [...v, id])).rows[0]!
      : (await q.query(`INSERT INTO ads (${cols.join(', ')}, created_by) VALUES (${cols.map((_, n) => `$${n + 1}`).join(',')}, $${cols.length + 1}) RETURNING id`, [...v, actor])).rows[0]!;
    await audit(q, actor, 'Oglasi', old ? 'Spremenjen osnutek oglasa' : 'Ustvarjen osnutek oglasa');
    return out.id as string;
  });
}

/** Človek potrdi točno to različico in znesek. Čas začetka upošteva Meta, zato aplikaciji takrat ni treba delovati. */
export async function publishAd(ctx: Ctx, actor: string, id: string, version: number): Promise<string> {
  const a = await ctx.db.tx(async (q) => {
    const x = (await q.query('SELECT * FROM ads WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!x) throw notFound('Oglas');
    if (x.state !== 'draft' && x.state !== 'failed') throw new AppError(409, 'Oglas je že poslan ali njegov izid še ni preverjen.');
    if (x.version !== version) throw new AppError(409, 'Oglas je medtem nekdo spremenil. Preglejte ga še enkrat.');
    checkTimes(x.start_at && new Date(x.start_at), new Date(x.end_at)); checkBudget(ctx, major(x.budget, x.currency), x.currency);
    await q.query(`UPDATE ads SET state = 'publishing', error = NULL, campaign_id = NULL, adset_id = NULL, ad_id = NULL, confirmed_by = $2, attempted_at = now() WHERE id = $1`, [id, actor]);
    return x;
  });
  const done = async (state: string, error: string | null, ids?: { campaignId: string; adsetId: string; adId: string }) => {
    await ctx.db.query(`UPDATE ads SET state = $2, error = $3, campaign_id = COALESCE($4, campaign_id), adset_id = $5, ad_id = $6, paused = false, published_at = CASE WHEN $2 = 'published' THEN now() END WHERE id = $1`, [id, state, error, ids?.campaignId ?? null, ids?.adsetId ?? null, ids?.adId ?? null]);
    await audit(ctx.db, actor, 'Oglasi', state === 'published' ? `Potrjen in objavljen oglas, največ ${major(a.budget, a.currency)} ${a.currency}` : state === 'failed' ? 'Objava oglasa ni uspela' : 'Izid objave oglasa ni znan');
    return state;
  };
  let acc: Awaited<ReturnType<typeof adAccount>>, igId: string | null = null;
  try {
    acc = await adAccount(ctx, a.account_id);
    if (a.instagram) { igId = (await ctx.db.query('SELECT ig_id FROM connections WHERE page_id = $1', [a.page_id])).rows[0]?.ig_id ?? null; if (!igId) throw new AppError(409, 'Instagram ni več povezan.'); }
  } catch (e) { await done('failed', (e as Error).message); throw e; }
  const r = await ctx.meta.adCreate({
    accountId: acc.id, token: acc.token, pageId: a.page_id, instagramId: igId, name: a.name, tag: tagOf(a.id),
    creative: a.kind === 'post' ? { kind: 'post', postId: a.source_post_id } : { kind: 'new', text: a.body, headline: a.headline, link: a.link, image: Buffer.from(a.image) },
    countries: a.countries, ageMin: a.age_min, ageMax: a.age_max, payor: a.payor, beneficiary: a.beneficiary, budget: a.budget, startAt: a.start_at ? new Date(a.start_at) : null, endAt: new Date(a.end_at)
  }, async (c) => { await ctx.db.query('UPDATE ads SET campaign_id = $2 WHERE id = $1', [id, c]); }).catch(() => ({ kind: 'unknown' as const }));
  return done(r.kind === 'sent' ? 'published' : r.kind, r.kind === 'failed' ? r.reason : null, r.kind === 'sent' ? r.ids : undefined);
}

/** Neznan izid razreši Meta sama: aktivna kampanja je objavljena, ustavljeno izbrišemo in dovolimo nov poskus. */
export async function checkAd(ctx: Ctx, actor: string, id: string): Promise<string> {
  const a = (await ctx.db.query(`UPDATE ads SET state = 'unknown' WHERE id = $1 AND (state = 'unknown' OR (state = 'publishing' AND attempted_at < now() - interval '5 minutes')) RETURNING *`, [id])).rows[0];
  if (!a) throw new AppError(409, 'Preverjanje trenutno ni potrebno. Če objava še poteka, počakajte 5 minut.');
  const acc = await adAccount(ctx, a.account_id);
  let state: string;
  try {
    const f = await ctx.meta.adFind(acc.id, acc.token, a.campaign_id, tagOf(a.id));
    if (f.state === 'active') state = 'published';
    else { if (f.state === 'paused' && f.id) await ctx.meta.adSetState(f.id, acc.token, 'DELETED'); state = 'failed'; }
  } catch (e) { throw new AppError(502, `Stanja ni bilo mogoče preveriti. ${(e as Error).message}`); }
  await ctx.db.query(`UPDATE ads SET state = $2, error = $3, published_at = CASE WHEN $2 = 'published' THEN attempted_at END WHERE id = $1 AND state = 'unknown'`, [id, state, state === 'failed' ? 'Preverjeno: oglas ni aktiven.' : null]);
  await audit(ctx.db, actor, 'Oglasi', state === 'published' ? 'Preverjeno: oglas je aktiven' : 'Preverjeno: oglas ni aktiven');
  return state;
}

async function live(ctx: Ctx, id: string) {
  const a = (await ctx.db.query(`SELECT * FROM ads WHERE id = $1`, [id])).rows[0];
  if (!a) throw notFound('Oglas');
  if (a.state !== 'published' || !a.campaign_id) throw new AppError(409, 'Oglas še ni objavljen.');
  return { a, acc: await adAccount(ctx, a.account_id) };
}
export async function pauseAd(ctx: Ctx, actor: string, id: string, paused: boolean): Promise<void> {
  const { a, acc } = await live(ctx, id);
  if (!paused && new Date(a.end_at) < new Date()) throw new AppError(409, 'Oglas se je že končal.');
  try { await ctx.meta.adSetState(a.campaign_id, acc.token, paused ? 'PAUSED' : 'ACTIVE'); } catch (e) { throw new AppError(502, `Sprememba ni potrjena, stanje preverite v Ads Managerju. ${(e as Error).message}`); }
  await ctx.db.query('UPDATE ads SET paused = $2 WHERE id = $1', [id, paused]);
  await audit(ctx.db, actor, 'Oglasi', paused ? 'Oglas ustavljen' : 'Oglas znova vključen');
}
export async function budgetAd(ctx: Ctx, actor: string, id: string, amount: number): Promise<void> {
  const { a, acc } = await live(ctx, id);
  if (!a.adset_id) throw new AppError(409, 'Proračun tega oglasa spremenite v Ads Managerju.');
  checkBudget(ctx, amount, a.currency);
  try { await ctx.meta.adSetBudget(a.adset_id, acc.token, minor(amount, a.currency)); } catch (e) { throw new AppError(502, `Sprememba ni potrjena, znesek preverite v Ads Managerju. ${(e as Error).message}`); }
  await ctx.db.query('UPDATE ads SET budget = $2 WHERE id = $1', [id, minor(amount, a.currency)]);
  await audit(ctx.db, actor, 'Oglasi', `Proračun spremenjen: ${major(a.budget, a.currency)} → ${amount} ${a.currency}`);
}

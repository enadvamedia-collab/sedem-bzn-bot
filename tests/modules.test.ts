import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import { publishDue } from '../src/core/content.js';
import { isPublicIp, matches, parseFeed } from '../src/core/mentions.js';
import { GraphApi } from '../src/meta/graph.js';
import { dedupeKeyOf } from '../src/meta/webhook.js';
import { fbComment, setup } from './helpers.js';

const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64');
const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Medij</title><item><title>Razpis Borzena za elektrarne</title><link>https://m.si/1</link><description><![CDATA[<b>Novo</b> &amp; dobro]]></description><pubDate>${new Date().toUTCString()}</pubDate></item><item><title>Vreme</title><link>https://m.si/2</link></item><item><title>Borzen slabo</title><link>javascript:alert(1)</link></item></channel></rss>`;
let t: Awaited<ReturnType<typeof setup>>, editor: Awaited<ReturnType<typeof t.login>>, owner: typeof editor, viewer: typeof editor;
beforeEach(async () => { t = await setup({ name: 'x', suggest: async () => ({ body: 'a', confidence: 1, note: null, sources: [], provider: 'x' }) }, async () => RSS); [editor, owner, viewer] = [await t.login('editor'), await t.login('owner'), await t.login('viewer')]; });
const pull = (id: string, text: string, o: any = {}) => { const e = { platform: 'facebook' as const, accountId: 'P1', kind: 'comment' as const, action: 'new' as const, externalId: id, parentId: null, postId: 'POST', senderId: o.from ?? 'U1', recipientId: null, senderName: 'Ana', senderUsername: null, text, hasAttachment: false, own: o.own ?? false, at: new Date(Date.now() - 60_000) }; return { event: { ...e, dedupeKey: dedupeKeyOf(e) }, postText: 'Objava', postUrl: 'https://fb.com/x' }; };

describe('branje komentarjev', () => {
  it('prebere enkrat, tudi če ga pošlje še webhook, in shrani objavo', async () => {
    t.meta.pulled = [pull('c1', 'Živjo')];
    expect((await editor('POST', '/api/comments/sync')).json().added).toBe(1);
    expect((await editor('POST', '/api/comments/sync')).json().added).toBe(0);
    await t.hook(fbComment('c1', 'Živjo'));
    const list = (await editor('GET', '/api/conversations')).json(); expect(list).toHaveLength(1);
    expect((await editor('GET', `/api/conversations/${list[0].id}`)).json()).toMatchObject({ post_text: 'Objava', messages: [{ body: 'Živjo' }] });
  });
  it('izbrisane osebe ne vrne nazaj', async () => {
    t.meta.pulled = [pull('c1', 'Živjo')]; await editor('POST', '/api/comments/sync');
    const c = (await editor('GET', '/api/conversations')).json()[0], id = (await editor('GET', `/api/conversations/${c.id}`)).json().messages[0].contact_id;
    await owner('DELETE', `/api/contacts/${id}`); await editor('POST', '/api/comments/sync');
    expect((await editor('GET', '/api/conversations')).json()).toHaveLength(0);
  });
});

describe('objave', () => {
  const make = async (o: object = {}) => (await editor('POST', '/api/posts', { body: 'Pozdrav', networks: ['facebook'], ...o })).json().id as string;
  const get = async (id: string) => (await editor('GET', '/api/posts')).json().posts.find((p: any) => p.id === id);
  it('brez potrditve ne objavi; po njej enkrat', async () => {
    const id = await make(); expect((await editor('POST', `/api/posts/${id}/publish`)).statusCode).toBe(409);
    await editor('POST', `/api/posts/${id}/approve`);
    await Promise.all([editor('POST', `/api/posts/${id}/publish`), editor('POST', `/api/posts/${id}/publish`)]);
    expect(t.meta.published).toHaveLength(1); expect((await get(id)).targets[0].state).toBe('published');
    expect((await editor('PUT', `/api/posts/${id}`, { body: 'x', networks: ['facebook'] })).statusCode).toBe(409);
  });
  it('sprememba prekliče potrditev', async () => {
    const id = await make(); await editor('POST', `/api/posts/${id}/approve`); await editor('PUT', `/api/posts/${id}`, { body: 'Novo', networks: ['facebook'] });
    expect((await get(id)).status).toBe('draft');
  });
  it('neznan izid blokira ponovitev do preverjanja', async () => {
    const id = await make(); await editor('POST', `/api/posts/${id}/approve`); t.meta.next = { kind: 'unknown' };
    await editor('POST', `/api/posts/${id}/publish`); expect((await editor('POST', `/api/posts/${id}/publish`)).statusCode).toBe(409);
    await editor('POST', `/api/posts/${id}/resolve`, { platform: 'facebook', published: false }); await editor('POST', `/api/posts/${id}/publish`);
    expect(t.meta.published).toHaveLength(2);
  });
  it('Instagram zahteva sliko; slika je javna šele po potrditvi', async () => {
    expect((await editor('POST', '/api/posts', { body: 'a', networks: ['instagram'] })).statusCode).toBe(400);
    expect((await editor('POST', '/api/posts', { body: 'a', networks: ['instagram'], image: Buffer.from('<svg>'.repeat(50)).toString('base64') })).statusCode).toBe(400);
    const id = await make({ networks: ['facebook', 'instagram'], image: JPG }), url = `/media/${(await get(id)).image_key}.jpg`;
    expect((await t.app.inject(url)).statusCode).toBe(404); await editor('POST', `/api/posts/${id}/approve`);
    const r = await t.app.inject(url); expect(r.statusCode).toBe(200); expect(r.headers['content-type']).toBe('image/jpeg');
    await editor('POST', `/api/posts/${id}/publish`); expect(t.meta.published.map((p) => [p.platform, p.accountId]).sort()).toEqual([['facebook', 'P1'], ['instagram', 'IG1']]);
    await editor('POST', '/api/posts/metrics'); expect((await get(id)).targets[0].metrics.shares).toBeNull();
  });
  it('bralec ne more objavljati', async () => { const id = await make(); expect((await viewer('POST', `/api/posts/${id}/approve`)).statusCode).toBe(403); });
});

describe('oglasi', () => {
  it('poveže račun ločeno od strani in žetona ne pokaže', async () => {
    expect((await viewer('GET', '/api/ads')).json()).toEqual({ account: null });
    const { url } = (await owner('POST', '/api/meta/start', { purpose: 'ads' })).json(); expect((await owner('GET', url)).headers.location).toBe('/#/nastavitve/oglasi');
    expect((await owner('GET', '/api/meta/pages')).statusCode).toBe(409);
    expect((await owner('POST', '/api/meta/ad-accounts', { id: 'tuj' })).statusCode).toBe(404); expect((await owner('POST', '/api/meta/ad-accounts', { id: '1000' })).statusCode).toBe(200);
    const r = await viewer('GET', '/api/ads?days=7'); expect(r.json().report.days).toHaveLength(7); expect(r.body).not.toContain('token');
  });
});

describe('omembe', () => {
  it('najde sklon, prezre nevarno povezavo in ne podvaja', async () => {
    await editor('POST', '/api/mentions/keywords', { word: 'Borzen' }); expect((await editor('POST', '/api/mentions/sources', { url: 'https://m.si/rss' })).json().title).toBe('Medij');
    expect((await editor('POST', '/api/mentions/sync')).json().added).toBe(1); expect((await editor('POST', '/api/mentions/sync')).json().added).toBe(0);
    const m = (await viewer('GET', '/api/mentions')).json().items[0]; expect(m).toMatchObject({ title: 'Razpis Borzena za elektrarne', summary: 'Novo & dobro', tone: null });
    await editor('PUT', `/api/mentions/${m.id}`, { tone: 'negative' }); await editor('PUT', `/api/mentions/${m.id}`, { done: true });
    expect((await viewer('GET', '/api/mentions?show=negative')).json().items[0]).toMatchObject({ tone: 'negative', done: true });
  });
  it('ujemanje in varnost', () => {
    expect(matches('Borzen', 'novica o Borzenu')).toBe(true); expect(matches('Borzen', 'na borzi je mirno')).toBe(false); expect(matches('Točka OVE', 'nova točka OVE odprta')).toBe(true);
    for (const ip of ['127.0.0.1', '10.1.1.1', '169.254.169.254', '192.168.1.1', '::1', 'fd00::1', '::ffff:127.0.0.1']) expect(isPublicIp(ip)).toBe(false);
    expect(isPublicIp('193.2.1.66')).toBe(true); expect(() => parseFeed('<html><body>x</body></html>')).toThrow();
  });
});

describe('Graph API za nove module', () => {
  const cfg = loadConfig({ APP_MODE: 'demo' }), js = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s });
  const api = (f: (u: URL, i: any) => Response) => new GraphApi(cfg, (async (u: any, i: any) => f(new URL(String(u)), i)) as any);
  const ig = { platform: 'instagram', accountId: 'IG', token: 'T', text: 'a', imageUrl: 'https://x/i.jpg' } as const;
  it('Instagram: napaka priprave je varna, napaka objave neznana', async () => {
    expect((await api(() => js(500, {})).publish(ig)).kind).toBe('failed');
    expect((await api((u) => (u.pathname.endsWith('/media') ? js(200, { id: 'c' }) : u.pathname.endsWith('/c') ? js(200, { status_code: 'FINISHED' }) : js(500, {}))).publish(ig)).kind).toBe('unknown');
  });
  it('manjkajoča metrika ostane null', async () => {
    const r = await api((u) => (u.pathname.endsWith('/insights') ? js(400, { error: { code: 100 } }) : js(200, { reactions: { summary: { total_count: 0 } } }))).metrics('facebook', 'p', 'T');
    expect(r.metrics).toEqual({ reach: null, views: null, reactions: 0, comments: null, shares: null });
  });
  it('komentar s strani ima isti ključ kot webhook', async () => {
    const now = new Date().toISOString();
    const [c] = await api(() => js(200, { data: [{ id: 'POST', message: 'O', comments: { data: [{ id: 'c1', message: 'x', from: { id: 'U1', name: 'Ana' }, created_time: now }, { id: 'star', message: 'y', created_time: '2020-01-01T00:00:00Z' }] } }] })).comments({ platform: 'facebook', accountId: 'P1', username: null, token: 'T', since: new Date(Date.now() - 1e6) });
    const { parseWebhook } = await import('../src/meta/webhook.js'); expect(c!.event.dedupeKey).toBe(parseWebhook(fbComment('c1', 'x')).events[0]!.dedupeKey);
  });
});

describe('zakazane objave', () => {
  const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  const make = async (publishAt: string | null = at(60)) => (await editor('POST', '/api/posts', { body: 'Pozdrav', networks: ['facebook'], publishAt })).json().id as string;
  const move = (id: string, min: number) => t.db.query('UPDATE posts SET publish_at = $2 WHERE id = $1', [id, at(min)]);
  const get = async (id: string) => (await editor('GET', '/api/posts')).json().posts.find((p: any) => p.id === id);
  it('objavi samo potrjeno, ob času in enkrat', async () => {
    const id = await make(), draft = await make(); await editor('POST', `/api/posts/${id}/approve`);
    expect(await publishDue(t.ctx)).toBe(0); await move(id, -2); await move(draft, -2);
    await Promise.all([publishDue(t.ctx), publishDue(t.ctx)]); await publishDue(t.ctx);
    expect(t.meta.published).toHaveLength(1); expect((await get(id)).targets[0].state).toBe('published'); expect((await get(draft)).targets).toEqual([]);
    expect((await owner('GET', '/api/summary')).json().recent[0].actor).toBe('Samodejno (potrdil: editor)');
  });
  it('preteklega časa ne sprejme in ga ne potrdi', async () => {
    expect((await editor('POST', '/api/posts', { body: 'a', networks: ['facebook'], publishAt: at(-5) })).statusCode).toBe(400);
    const id = await make(); await move(id, -5); expect((await editor('POST', `/api/posts/${id}/approve`)).statusCode).toBe(400);
  });
  it('zamujenega termina, preklica in spremembe ne objavi', async () => {
    const [late, off, edited] = [await make(), await make(), await make()]; for (const i of [late, off, edited]) await editor('POST', `/api/posts/${i}/approve`);
    await move(late, -61); expect((await get(late)).late).toBe(true);
    expect((await editor('POST', `/api/posts/${off}/unschedule`)).statusCode).toBe(200); expect(await get(off)).toMatchObject({ status: 'draft', publish_at: null });
    await editor('PUT', `/api/posts/${edited}`, { body: 'Novo', networks: ['facebook'], publishAt: at(5) }); await move(edited, -1);
    expect(await publishDue(t.ctx)).toBe(0); expect(t.meta.published).toHaveLength(0);
  });
  it('po zavrnitvi ali neznanem izidu ne poskuša sam znova', async () => {
    for (const next of [{ kind: 'failed', reason: 'x' }, { kind: 'unknown' }] as const) { const id = await make(); await editor('POST', `/api/posts/${id}/approve`); await move(id, -1); t.meta.next = next; await publishDue(t.ctx); await publishDue(t.ctx); expect((await get(id)).targets[0].state).toBe(next.kind); }
    expect(t.meta.published).toHaveLength(2);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import { encrypt } from '../src/core/crypto.js';
import { runRetention } from '../src/core/retention.js';
import { dm, fbComment, igComment, setup } from './helpers.js';

const DAY = 86_400_000;
let t: Awaited<ReturnType<typeof setup>>;
let editor: Awaited<ReturnType<typeof t.login>>, owner: typeof editor, viewer: typeof editor;
beforeEach(async () => { t = await setup(); [editor, owner, viewer] = [await t.login('editor'), await t.login('owner'), await t.login('viewer')]; });
const convs = async () => (await editor('GET', '/api/conversations')).json() as any[];
const detail = async (id: string) => (await editor('GET', `/api/conversations/${id}`)).json();
const settle = () => new Promise((r) => setTimeout(r, 60));

describe('sprejem', () => {
  it('zavrne napačen podpis in ničesar ne shrani', async () => {
    expect((await t.hook(fbComment('c1', 'x'), 'sha256=' + '0'.repeat(64))).statusCode).toBe(403);
    expect(await convs()).toHaveLength(0);
  });
  it('preveri naročnino', async () => {
    const u = (tok: string) => t.app.inject(`/webhooks/meta?hub.mode=subscribe&hub.verify_token=${tok}&hub.challenge=123`);
    expect((await u('demo-verify-token')).body).toBe('123');
    expect((await u('napacen')).statusCode).toBe(403);
  });
  it('isti dogodek shrani enkrat', async () => {
    await t.hook(fbComment('c1', 'Pozdrav')); await t.hook(fbComment('c1', 'Pozdrav'));
    const [c] = await convs(); expect((await detail(c.id)).messages).toHaveLength(1);
  });
  it('odgovore v niti združi, tudi odgovor na odgovor', async () => {
    await t.hook(fbComment('c1', 'a')); await t.hook(fbComment('c2', 'b', { parent: 'c1', from: 'U2' })); await t.hook(fbComment('c3', 'c', { parent: 'c2', from: 'U3' }));
    expect(await convs()).toHaveLength(1);
  });
  it('prezre stran, ki ni povezana', async () => {
    const b = fbComment('c1', 'x'); b.entry[0]!.id = 'TUJA';
    expect((await t.hook(b)).statusCode).toBe(200); expect(await convs()).toHaveLength(0);
  });
  it('izbris na omrežju izbriše besedilo in predlog', async () => {
    await t.hook(fbComment('c1', 'skrivnost')); await settle();
    await t.hook(fbComment('c1', '', { verb: 'remove' }));
    const [c] = await convs(); const d = await detail(c.id);
    expect(d.messages[0]).toMatchObject({ body: '', deleted: true }); expect(d.suggestion).toBeNull(); expect(d.status).toBe('closed');
  });
  it('lasten odgovor, napisan na Facebooku, zapre pogovor', async () => {
    await t.hook(fbComment('c1', 'vprašanje', { ago: 60_000 })); await t.hook(fbComment('c2', 'odgovor', { parent: 'c1', from: 'P1' }));
    const [c] = await convs(); expect(c.status).toBe('answered');
    expect((await detail(c.id)).messages[1]).toMatchObject({ direction: 'out', state: 'sent' });
  });
});

describe('pošiljanje', () => {
  const sendTo = (id: string, text = 'Odgovor', requestId = t.rid()) => editor('POST', `/api/conversations/${id}/send`, { text, requestId });
  it('pošlje enkrat, tudi ob dvojnem kliku', async () => {
    await t.hook(fbComment('c1', 'x')); const [c] = await convs(); const r = t.rid();
    await Promise.all([sendTo(c.id, 'Odgovor', r), sendTo(c.id, 'Odgovor', r)]);
    expect(t.meta.sent).toHaveLength(1); expect(t.meta.sent[0]).toMatchObject({ target: 'c1', token: 'tok', kind: 'comment' });
    expect((await convs())[0].status).toBe('answered');
  });
  it('po neznanem izidu blokira novo pošiljanje, dokler človek ne preveri', async () => {
    await t.hook(fbComment('c1', 'x')); const [c] = await convs();
    t.meta.next = { kind: 'unknown' };
    expect((await sendTo(c.id)).json().state).toBe('unknown');
    expect((await sendTo(c.id)).statusCode).toBe(409); expect(t.meta.sent).toHaveLength(1);
    const m = (await detail(c.id)).messages.at(-1);
    await editor('POST', `/api/messages/${m.id}/resolve`, { sent: false });
    expect((await sendTo(c.id)).json().state).toBe('sent');
  });
  it('lastni odmev potrdi neznan izid in ga ne podvoji', async () => {
    await t.hook(dm('m1', 'x')); const [c] = await convs(); t.meta.next = { kind: 'unknown' };
    await sendTo(c.id, 'Živjo'); await t.hook(dm('m2', 'Živjo', { echo: true }));
    const d = await detail(c.id); expect(d.messages).toHaveLength(2); expect(d.messages[1].state).toBe('sent'); expect(d.status).toBe('answered');
  });
  it('zavrnitev pokaže razlog in dovoli nov poskus', async () => {
    await t.hook(fbComment('c1', 'x')); const [c] = await convs(); t.meta.next = { kind: 'failed', reason: 'Razlog' };
    await sendTo(c.id); expect((await detail(c.id)).messages[1]).toMatchObject({ state: 'failed', error: 'Razlog' });
    expect((await sendTo(c.id)).json().state).toBe('sent');
  });
  it('zasebnega sporočila po 24 urah ne pošlje', async () => {
    await t.hook(dm('m1', 'x', { ago: 25 * 3600_000 })); const [c] = await convs();
    expect((await sendTo(c.id)).statusCode).toBe(409); expect(t.meta.sent).toHaveLength(0);
  });
  it('na Instagramu odgovori na komentar prve ravni', async () => {
    await t.hook(igComment('i1', 'a')); await t.hook(igComment('i2', 'b', { parent: 'i1', from: 'I2' })); const [c] = await convs();
    await sendTo(c.id); expect(t.meta.sent[0]!.target).toBe('i1');
  });
});

describe('pravice', () => {
  it('bralec ne pošilja, urednik ne vidi nastavitev', async () => {
    await t.hook(fbComment('c1', 'x')); const [c] = await convs();
    expect((await viewer('POST', `/api/conversations/${c.id}/send`, { text: 'a', requestId: t.rid() })).statusCode).toBe(403);
    expect((await editor('GET', '/api/settings')).statusCode).toBe(403);
    expect((await t.app.inject('/api/conversations')).statusCode).toBe(401);
  });
  it('lastnik spremeni ime, staro izgine iz dnevnika', async () => {
    const u = (await owner('GET', '/api/settings')).json().users.find((x: any) => x.username === 'editor');
    expect((await editor('PUT', `/api/users/${u.id}/name`, { displayName: 'X' })).statusCode).toBe(403);
    expect((await owner('PUT', `/api/users/${u.id}/name`, { displayName: 'Sedem ekipa' })).statusCode).toBe(200);
    const actors = (await viewer('GET', '/api/audit')).json().map((x: any) => x.actor); expect(actors).toContain('Sedem ekipa'); expect(actors).not.toContain('editor');
  });
  it('zahteva žeton CSRF', async () => {
    const r = await t.app.inject({ method: 'POST', url: '/api/login', payload: { username: 'owner', password: 'dovolj-dolgo-geslo' } });
    expect((await t.app.inject({ method: 'POST', url: '/api/logout', headers: { cookie: `${r.cookies[0]!.name}=${r.cookies[0]!.value}` } })).statusCode).toBe(403);
  });
  it('po petih napačnih geslih zaklene prijavo', async () => {
    const tryIt = (password: string) => t.app.inject({ method: 'POST', url: '/api/login', payload: { username: 'owner', password } });
    for (let i = 0; i < 5; i++) expect((await tryIt('napačno')).statusCode).toBe(401);
    expect((await tryIt('dovolj-dolgo-geslo')).statusCode).toBe(429);
  });
});

describe('zasebnost', () => {
  it('po 12 mesecih izbriše sporočila, po 30 dneh imena', async () => {
    await t.hook(fbComment('c1', 'novo', { from: 'U1' })); await t.hook(fbComment('c2', 'srednje', { from: 'U2', ago: 40 * DAY, name: 'Star Znanec' })); await t.hook(fbComment('c3', 'staro', { from: 'U3', ago: 300 * DAY }));
    await runRetention(t.db, t.cfg, new Date(Date.now() + 80 * DAY - 60 * DAY));
    // Beremo iz baze: premaknjen čas izbriše tudi testne seje.
    expect((await t.db.query('SELECT name FROM contacts ORDER BY last_seen_at DESC')).rows.map((x) => x.name)).toEqual(['Ana Kos', null, null]);
    expect((await t.db.query('SELECT 1 FROM messages')).rows).toHaveLength(3);
    expect((await runRetention(t.db, t.cfg, new Date(Date.now() + 80 * DAY))).messages).toBe(1);
    expect((await t.db.query('SELECT 1 FROM conversations')).rows).toHaveLength(2);
  });
  it('na zahtevo izbriše osebo, njena sporočila in odgovore, drugih ne', async () => {
    await t.hook(fbComment('c1', 'ena', { ago: 5000 })); await t.hook(dm('m1', 'dva')); await t.hook(fbComment('c9', 'tuje', { from: 'U9' }));
    const c = (await convs()).find((x) => x.kind === 'comment' && x.last_body === 'ena'); await editor('POST', `/api/conversations/${c.id}/send`, { text: 'odgovor', requestId: t.rid() });
    const contact = (await detail(c.id)).messages[0].contact_id;
    expect((await editor('DELETE', `/api/contacts/${contact}`)).statusCode).toBe(403);
    expect((await owner('DELETE', `/api/contacts/${contact}`)).statusCode).toBe(200);
    expect((await convs()).map((x) => x.last_body)).toEqual(['tuje']);
    expect((await t.db.query('SELECT count(*)::int AS n FROM messages')).rows[0]!.n).toBe(1);
  });
  it('dnevnik ne vsebuje besedila ali imena', async () => {
    await t.hook(fbComment('c1', 'zaupno besedilo')); const [c] = await convs(); await editor('POST', `/api/conversations/${c.id}/send`, { text: 'skrivni odgovor', requestId: t.rid() });
    expect((await viewer('GET', '/api/audit')).body).not.toMatch(/zaupno|skrivni|Ana Kos/);
  });
});

describe('povezava z Meto', () => {
  it('poveže stran in žetona ne pokaže', async () => {
    const { url } = (await owner('POST', '/api/meta/start')).json();
    expect((await owner('GET', url)).headers.location).toBe('/#/nastavitve/izbira');
    const pages = await owner('GET', '/api/meta/pages'); expect(pages.body).not.toContain('token');
    expect((await owner('POST', '/api/meta/connect', { pageId: 'demo-page' })).statusCode).toBe(200);
    expect((await owner('GET', '/api/settings')).body).not.toMatch(/token/i);
    expect((await owner('GET', url)).headers.location).toBe('/#/nastavitve/napaka'); // stanje velja enkrat
  });
  it('tuje stanje zavrne', async () => { expect((await owner('GET', '/api/meta/callback?code=x&state=tuje')).headers.location).toBe('/#/nastavitve/napaka'); });
  it('šifriran žeton ni berljiv', () => { expect(encrypt('tajno', t.cfg.encryptionKey)).not.toContain('tajno'); });
});

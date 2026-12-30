import { beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/core/config.js';
import { encrypt } from '../src/core/crypto.js';
import { GraphApi, type AdInput } from '../src/meta/graph.js';
import { setup } from './helpers.js';
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64'), H = 3_600_000, iso = (h: number) => new Date(Date.now() + h * H).toISOString();
let t: Awaited<ReturnType<typeof setup>>, editor: Awaited<ReturnType<typeof t.login>>, owner: typeof editor, viewer: typeof editor;
beforeEach(async () => { t = await setup(); [editor, owner, viewer] = [await t.login('editor'), await t.login('owner'), await t.login('viewer')]; await t.db.query('INSERT INTO ad_connections (account_id, name, currency, user_token_enc) VALUES ($1,$2,$3,$4)', ['1000', 'R', 'EUR', encrypt('utok', t.cfg.encryptionKey)]); });
const draft = (o: object = {}) => ({ name: 'Vodnik', kind: 'new', body: 'Besedilo', headline: 'Naslov', link: 'https://borzen.si', image: JPG, countries: ['SI'], ageMin: 25, ageMax: 65, instagram: false, payor: 'Sedem', beneficiary: 'Borzen', budget: 50, startAt: null, endAt: iso(72), ...o });
const make = async (o: object = {}) => (await editor('POST', '/api/ads/created', draft(o))).json().id as string;
const get = async (id: string) => (await viewer('GET', '/api/ads/created')).json().ads.find((a: any) => a.id === id);
const publish = (u: typeof owner, id: string, version = 1, o: object = {}) => u('POST', `/api/ads/created/${id}/publish`, { version, notSpecial: true, ...o });

describe('ustvarjanje oglasov', () => {
  it('urednik pripravi, denar potrdi samo lastnik, in to enkrat', async () => {
    const id = await make(); expect(t.meta.ads).toHaveLength(0);
    expect((await publish(editor, id)).statusCode).toBe(403); expect((await publish(owner, id, 1, { notSpecial: false })).statusCode).toBe(400);
    const r = await Promise.all([publish(owner, id), publish(owner, id)]); expect(r.map((x) => x.statusCode).sort()).toEqual([200, 409]);
    expect(t.meta.ads).toHaveLength(1); expect(t.meta.ads[0]).toMatchObject({ budget: 5000, startAt: null, payor: 'Sedem', beneficiary: 'Borzen', instagramId: null });
    expect(await get(id)).toMatchObject({ state: 'published', budget: 50, confirmed_by: 'owner' });
    expect((await editor('PUT', `/api/ads/created/${id}`, draft())).statusCode).toBe(409); expect((await editor('DELETE', `/api/ads/created/${id}`)).statusCode).toBe(409);
  });
  it('zakazan začetek dobi Meta; pretečen čas ustavi potrditev', async () => {
    const start = iso(48), id = await make({ startAt: start, endAt: iso(100) }); await publish(owner, id); expect(t.meta.ads[0]!.startAt!.toISOString()).toBe(start);
    const old = await make({ startAt: iso(1), endAt: iso(80) }); await t.db.query(`UPDATE ads SET start_at = now() - interval '1 hour' WHERE id = $1`, [old]);
    expect((await publish(owner, old)).statusCode).toBe(400); expect(t.meta.ads).toHaveLength(1); expect((await get(old)).state).toBe('draft');
  });
  it('lastnik potrdi natanko pregledano različico', async () => { const id = await make(); await editor('PUT', `/api/ads/created/${id}`, draft({ budget: 400, image: undefined })); expect((await publish(owner, id, 1)).statusCode).toBe(409); expect((await publish(owner, id, 2)).statusCode).toBe(200); });
  it.each([[{ budget: 501 }], [{ endAt: iso(5) }], [{ link: 'http://x.si' }], [{ image: undefined }], [{ ageMin: 17 }], [{ countries: [] }], [{ countries: ['US'] }], [{ kind: 'post', postId: 'tuja' }], [{ startAt: iso(-1) }], [{ payor: '' }]])('zavrne %j', async (o) => { expect((await editor('POST', '/api/ads/created', draft(o))).statusCode).toBe(400); });
  it('neznan izid razreši Meta, ne ponovitev', async () => {
    const id = await make(); t.meta.nextAd = { kind: 'unknown' }; expect((await publish(owner, id)).json().state).toBe('unknown'); expect((await publish(owner, id)).statusCode).toBe(409);
    t.meta.adNow = 'paused'; expect((await editor('POST', `/api/ads/created/${id}/check`)).json().state).toBe('failed'); expect(t.meta.adCalls[0]).toMatch(/:DELETED$/);
    t.meta.nextAd = { kind: 'unknown' }; await publish(owner, id); t.meta.adNow = 'active'; expect((await editor('POST', `/api/ads/created/${id}/check`)).json().state).toBe('published');
  });
  it('ustavi lahko urednik, vključi in spremeni znesek le lastnik', async () => {
    const id = await make(); await publish(owner, id); const u = `/api/ads/created/${id}`;
    expect((await viewer('POST', `${u}/pause`)).statusCode).toBe(403); expect((await editor('POST', `${u}/pause`)).statusCode).toBe(200); expect((await get(id)).paused).toBe(true);
    expect((await editor('POST', `${u}/resume`)).statusCode).toBe(403); expect((await editor('POST', `${u}/budget`, { amount: 60 })).statusCode).toBe(403); expect((await owner('POST', `${u}/budget`, { amount: 900 })).statusCode).toBe(400);
    expect((await owner('POST', `${u}/budget`, { amount: 60.5 })).statusCode).toBe(200); await owner('POST', `${u}/resume`); expect(t.meta.adCalls.map((c) => c.split(':')[1])).toEqual(['PAUSED', '6050', 'ACTIVE']); expect((await get(id)).budget).toBe(60.5);
  });
  it('oglas za obstoječo objavo; evidenca ostane po odstranitvi računa', async () => {
    const id = await make({ kind: 'post', postId: 'demo-page_1', image: undefined, link: null }); await publish(owner, id); expect(t.meta.ads[0]!.creative).toEqual({ kind: 'post', postId: 'demo-page_1' });
    await owner('DELETE', '/api/ads/connection'); expect((await get(id)).state).toBe('published'); expect((await owner('POST', `/api/ads/created/${id}/pause`)).statusCode).toBe(409);
  });
});

describe('oglasi v Graph API', () => {
  const js = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s }), cfg = loadConfig({ APP_MODE: 'demo' });
  const input: AdInput = { accountId: '1', token: 'T', pageId: 'P', instagramId: null, name: 'N', tag: 'SB-1', creative: { kind: 'new', text: 'a', headline: 'b', link: 'https://x.si', image: Buffer.from('x') }, countries: ['SI'], ageMin: 18, ageMax: 65, payor: 'A', beneficiary: 'B', budget: 5000, startAt: null, endAt: new Date() };
  const go = async (fail: (p: string, b: any) => Response | null) => {
    const calls: [string, string, any][] = [];
    const g = new GraphApi(cfg, (async (u: any, i: any) => { const p = new URL(String(u)).pathname.replace(/^\/v[\d.]+\//, ''), b = i.body ? JSON.parse(i.body) : null; calls.push([i.method, p, b]); return fail(p, b) ?? js(200, p.endsWith('adimages') ? { images: { x: { hash: 'h' } } } : { id: p.split('/').at(-1), status: 'PAUSED' }); }) as any);
    return { r: await g.adCreate(input, async () => undefined), calls };
  };
  it('kampanja nastane ustavljena in se vključi šele na koncu', async () => {
    const { r, calls } = await go(() => null); expect(r.kind).toBe('sent');
    expect(calls.map((c) => c[1])).toEqual(['act_1/adimages', 'act_1/campaigns', 'act_1/adsets', 'act_1/adcreatives', 'act_1/ads', 'campaigns']);
    expect(calls[1]![2]).toMatchObject({ status: 'PAUSED', special_ad_categories: [] }); expect(calls[2]![2]).toMatchObject({ lifetime_budget: 5000, dsa_payor: 'A', dsa_beneficiary: 'B', targeting: { publisher_platforms: ['facebook'], targeting_automation: { advantage_audience: 0 } } }); expect(calls[5]![2]).toEqual({ status: 'ACTIVE' });
  });
  it('napaka pred koncem pobriše kampanjo in ne vključi ničesar', async () => {
    const { r, calls } = await go((p) => (p.endsWith('adcreatives') ? js(400, { error: { code: 100, error_subcode: 1885183 } }) : null));
    expect(r).toMatchObject({ kind: 'failed', reason: expect.stringContaining('Live') }); expect(calls.at(-1)).toEqual(['POST', 'campaigns', { status: 'DELETED' }]); expect(calls.some((c) => c[2]?.status === 'ACTIVE' && c[1] === 'campaigns')).toBe(false);
  });
  it('nejasna vključitev: velja stanje pri Meti', async () => {
    const f = (s: string) => go((p, b) => (p === 'campaigns' ? (b ? js(500, {}) : js(200, { status: s })) : null));
    expect((await f('ACTIVE')).r.kind).toBe('sent'); expect((await f('PAUSED')).r.kind).toBe('unknown');
  });
});

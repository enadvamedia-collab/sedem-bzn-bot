import { describe, expect, it } from 'vitest';
import { AnthropicSuggester, LocalSuggester } from '../src/ai/suggest.js';
import { loadConfig, SCOPES } from '../src/core/config.js';
import { GraphApi } from '../src/meta/graph.js';
import { setup, fbComment } from './helpers.js';

const cfg = loadConfig({ APP_MODE: 'live', DATABASE_URL: 'x', APP_BASE_URL: 'https://bot.example', APP_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'), META_APP_ID: '1', META_APP_SECRET: 's', META_WEBHOOK_VERIFY_TOKEN: 'v', AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'k' });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const base = { platform: 'facebook', kind: 'comment', pageId: 'P', target: 'C', text: 'a', token: 'TOK' } as const;

describe('Graph API', () => {
  it('žeton pošlje v glavi, ne v naslovu', async () => {
    let seen: any; const api = new GraphApi(cfg, (async (u: any, i: any) => { seen = { u: String(u), i }; return json(200, { id: '9' }); }) as any);
    expect(await api.send(base)).toEqual({ kind: 'sent', id: '9' });
    expect(seen.u).toContain('/v26.0/C/comments'); expect(seen.u).not.toContain('TOK'); expect(seen.i.headers.authorization).toBe('Bearer TOK');
  });
  it('zasebno sporočilo pošlje stran', async () => {
    let b: any, u = ''; const api = new GraphApi(cfg, (async (x: any, i: any) => { u = String(x); b = JSON.parse(i.body); return json(200, { message_id: 'm' }); }) as any);
    await api.send({ ...base, platform: 'instagram', kind: 'dm' }); expect(u).toContain('/P/messages'); expect(b).toEqual({ recipient: { id: 'C' }, messaging_type: 'RESPONSE', message: { text: 'a' } });
  });
  it.each([
    ['jasna zavrnitev', () => json(400, { error: { code: 10, error_subcode: 2018278 } }), 'failed'],
    ['napaka strežnika', () => json(500, { error: { code: 1 } }), 'unknown'],
    ['koda 2 z 400', () => json(400, { error: { code: 2 } }), 'unknown'],
    ['200 brez ID', () => json(200, {}), 'unknown'],
    ['prekinitev', () => { throw new Error('net'); }, 'unknown']
  ])('%s', async (_n, f, kind) => { expect((await new GraphApi(cfg, (async () => f()) as any).send(base)).kind).toBe(kind); });
  it('prijavni naslov vsebuje samo potrebna dovoljenja', () => {
    const u = new URL(new GraphApi(cfg).loginUrl('st', SCOPES.page)); expect(u.searchParams.get('redirect_uri')).toBe('https://bot.example/api/meta/callback'); expect(u.searchParams.get('scope')).not.toContain('ads');
  });
});

describe('predlogi', () => {
  const k = [{ id: 'a', title: 'Delovni čas', section: '', body: 'Dosegljivi smo od 9. do 12. ure.' }];
  it('brez vira je zanesljivost nizka', async () => {
    const s = await new LocalSuggester().suggest({ kind: 'dm', thread: [{ from: 'oseba', text: 'Kakšna je barva neba?' }], knowledge: k, rules: [] });
    expect(s.sources).toEqual([]); expect(s.confidence).toBeLessThan(40);
  });
  it('AI ne dobi telefona in e-pošte; izmišljen vir se zavrže', async () => {
    let body = ''; const f = (async (_u: any, i: any) => { body = String(i.body); return json(200, { id: 'm', type: 'message', role: 'assistant', model: 'x', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify({ reply: 'Pozdravljeni.', confidence: 95, source_ids: ['K7'], note: '' }) }] }); }) as any;
    const s = await new AnthropicSuggester(cfg, f).suggest({ kind: 'dm', thread: [{ from: 'oseba', text: 'Pokličite 041 123 456 ali pišite na ana@primer.si' }], knowledge: k, rules: [] });
    expect(body).not.toMatch(/041 123|ana@primer/); expect(s.sources).toEqual([]); expect(s.confidence).toBe(40);
  });
  it('napaka AI ne izgubi sporočila', async () => {
    const t = await setup({ name: 'x', suggest: async () => { throw new Error('dol'); } });
    expect((await t.hook(fbComment('c1', 'vprašanje'))).statusCode).toBe(200); await new Promise((r) => setTimeout(r, 50));
    expect((await t.db.query('SELECT body FROM messages')).rows).toEqual([{ body: 'vprašanje' }]);
  });
});
it('način live brez nastavitev se ne zažene', () => { expect(() => loadConfig({ APP_MODE: 'live' })).toThrow(/DATABASE_URL/); });

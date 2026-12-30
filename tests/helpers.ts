import { randomUUID } from 'node:crypto';
import { LocalSuggester, type Suggester } from '../src/ai/suggest.js';
import { buildApp } from '../src/api/app.js';
import { loadConfig } from '../src/core/config.js';
import { encrypt, hashPassword } from '../src/core/crypto.js';
import type { Ctx } from '../src/core/inbox.js';
import { connectLocal, migrate } from '../src/db/db.js';
import { FakeApi } from '../src/meta/graph.js';
import { signWebhookBody } from '../src/meta/signature.js';

export async function setup(ai: Suggester = new LocalSuggester(), feed?: (u: string) => Promise<string>) {
  const db = await connectLocal(); await migrate(db);
  const cfg = loadConfig({ APP_MODE: 'demo' }), meta = new FakeApi();
  const ctx: Ctx = { db, cfg, meta, ai, log: () => undefined };
  const app = buildApp(ctx, feed); await app.ready();
  await db.query('INSERT INTO connections (page_id, page_name, page_token_enc, ig_id, ig_username) VALUES ($1,$2,$3,$4,$5)', ['P1', 'Stran', encrypt('tok', cfg.encryptionKey), 'IG1', 'stran']);
  const pw = 'dovolj-dolgo-geslo', hash = await hashPassword(pw);
  for (const r of ['owner', 'editor', 'viewer']) await db.query('INSERT INTO users (username, display_name, password_hash, role) VALUES ($1,$1,$2,$1)', [r, hash]);
  const login = async (u: string) => {
    const r = await app.inject({ method: 'POST', url: '/api/login', payload: { username: u, password: pw } });
    const c = r.cookies[0]!; const h = { cookie: `${c.name}=${c.value}`, 'x-csrf-token': r.json().user.csrf };
    return (method: any, url: string, payload?: object) => app.inject({ method, url, headers: h, ...(payload ? { payload } : {}) });
  };
  const hook = (body: object, sig?: string) => {
    const raw = JSON.stringify(body);
    return app.inject({ method: 'POST', url: '/webhooks/meta', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig ?? signWebhookBody(raw, cfg.metaAppSecret) }, payload: raw });
  };
  return { db, cfg, meta, ctx, app, login, hook, rid: randomUUID };
}
export const sec = (msAgo = 0) => Math.floor((Date.now() - msAgo) / 1000);
export const fbComment = (id: string, text: string, o: any = {}) => ({ object: 'page', entry: [{ id: 'P1', time: sec(o.ago), changes: [{ field: 'feed', value: { item: 'comment', verb: o.verb ?? 'add', comment_id: id, post_id: 'POST', parent_id: o.parent ?? 'POST', from: { id: o.from ?? 'U1', name: o.name ?? 'Ana Kos' }, message: text, created_time: sec(o.ago) } }] }] });
export const igComment = (id: string, text: string, o: any = {}) => ({ object: 'instagram', entry: [{ id: 'IG1', time: sec(o.ago), changes: [{ field: 'comments', value: { id, text, from: { id: o.from ?? 'I1', username: 'ana' }, media: { id: 'M' }, ...(o.parent ? { parent_id: o.parent } : {}) } }] }] });
export const dm = (id: string, text: string, o: any = {}) => ({ object: 'page', entry: [{ id: 'P1', time: Date.now(), messaging: [{ sender: { id: o.echo ? 'P1' : o.from ?? 'U1' }, recipient: { id: o.echo ? o.from ?? 'U1' : 'P1' }, timestamp: Date.now() - (o.ago ?? 0), message: { mid: id, text, ...(o.echo ? { is_echo: true } : {}) } }] }] });

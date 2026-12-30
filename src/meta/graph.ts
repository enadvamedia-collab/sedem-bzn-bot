import { hmacHex } from '../core/crypto.js';
import type { Config } from '../core/config.js';

export type SendResult =
  | { kind: 'sent'; id: string }
  /** Meta je zahtevo zanesljivo zavrnila. */
  | { kind: 'failed'; reason: string }
  /** Ne vemo, ali je bilo poslano. Nikoli ne pošiljaj znova brez preverjanja. */
  | { kind: 'unknown' };

export interface SendInput { platform: 'facebook' | 'instagram'; kind: 'comment' | 'dm'; pageId: string; target: string; text: string; token: string }
export interface MetaPage { id: string; name: string; token: string; igId: string | null; igUsername: string | null }
export interface MetaApi {
  send(i: SendInput): Promise<SendResult>;
  loginUrl(state: string): string;
  exchangeCode(code: string): Promise<string>;
  pages(userToken: string): Promise<MetaPage[]>;
  subscribe(page: MetaPage): Promise<void>;
  unsubscribe(pageId: string, token: string): Promise<void>;
  profile(platform: 'facebook' | 'instagram', id: string, token: string): Promise<{ name: string | null; username: string | null; avatar: string | null } | null>;
  post(platform: 'facebook' | 'instagram', id: string, token: string): Promise<{ text: string | null; url: string | null } | null>;
}

const WINDOW = new Set([2018278, 2534022, 2018065]);
const GONE = new Set([551, 2018001]);
interface GraphErr { code?: number; error_subcode?: number; message?: string }

export function explainError(e: GraphErr): string {
  if (e.error_subcode && WINDOW.has(e.error_subcode)) return 'Minilo je več kot 24 ur od zadnjega sporočila osebe, zato Meta odgovora ne dovoli.';
  if (e.code && GONE.has(e.code)) return 'Oseba trenutno ne sprejema sporočil.';
  if (e.code === 190 || e.code === 102) return 'Povezava s stranjo je potekla. Lastnik jo mora obnoviti v Nastavitvah.';
  if (e.code === 10 || (e.code && e.code >= 200 && e.code < 300)) return 'Aplikacija nima dovoljenja za to dejanje.';
  if (e.code === 100 && e.error_subcode === 33) return 'Komentar je bil medtem izbrisan ali ni več viden.';
  if (e.code && [4, 17, 32, 613, 80001, 80002, 80006].includes(e.code)) return 'Meta začasno omejuje število zahtev. Poskusite čez nekaj minut.';
  return `Meta je zahtevo zavrnila (koda ${e.code ?? '?'}).`;
}

export class GraphApi implements MetaApi {
  private readonly base: string;
  constructor(private readonly cfg: Config, private readonly fetchImpl: typeof fetch = fetch) {
    this.base = `https://graph.facebook.com/${cfg.META_GRAPH_VERSION}`;
  }
  private proof(token: string) { return hmacHex(token, this.cfg.metaAppSecret); }

  /** Žeton gre vedno v glavo, nikoli v naslov. En poskus, brez samodejnega ponavljanja. */
  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, token: string, params: Record<string, unknown> = {}): Promise<T> {
    const url = new URL(`${this.base}/${path}`);
    url.searchParams.set('appsecret_proof', this.proof(token));
    if (method !== 'POST') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url, {
      method, headers: { authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(params) } : {}), signal: AbortSignal.timeout(15_000)
    });
    const body: any = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(body?.error ? explainError(body.error) : `HTTP ${res.status}`), { status: res.status, graph: body?.error as GraphErr | undefined });
    return body as T;
  }

  async send(i: SendInput): Promise<SendResult> {
    const seg = encodeURIComponent(i.kind === 'dm' ? i.pageId : i.target);
    const path = i.kind === 'dm' ? `${seg}/messages` : `${seg}/${i.platform === 'facebook' ? 'comments' : 'replies'}`;
    const body = i.kind === 'dm' ? { recipient: { id: i.target }, messaging_type: 'RESPONSE', message: { text: i.text } } : { message: i.text };
    try {
      const r = await this.call<{ id?: string; message_id?: string } | null>('POST', path, i.token, body);
      const id = r?.message_id ?? r?.id;
      return id ? { kind: 'sent', id: String(id) } : { kind: 'unknown' };
    } catch (e: any) {
      // Zavrnjeno je samo, kar Meta izrecno zavrne. Kodi 1 in 2 ter 5xx ne dokazujeta ničesar.
      if (e.graph && e.status < 500 && e.graph.code !== 1 && e.graph.code !== 2) return { kind: 'failed', reason: explainError(e.graph) };
      return { kind: 'unknown' };
    }
  }

  get redirectUri() { return `${this.cfg.APP_BASE_URL}/api/meta/callback`; }
  loginUrl(state: string) {
    const u = new URL(`https://www.facebook.com/${this.cfg.META_GRAPH_VERSION}/dialog/oauth`);
    u.searchParams.set('client_id', this.cfg.META_APP_ID!);
    u.searchParams.set('redirect_uri', this.redirectUri);
    u.searchParams.set('state', state);
    u.searchParams.set('response_type', 'code');
    if (this.cfg.META_LOGIN_CONFIG_ID) u.searchParams.set('config_id', this.cfg.META_LOGIN_CONFIG_ID);
    else u.searchParams.set('scope', this.cfg.META_SCOPES.join(','));
    return u.toString();
  }
  /** Skrivnost aplikacije gre v telo zahteve, da je ni v dnevnikih naslovov. */
  private async token(params: Record<string, string>): Promise<string> {
    const res = await this.fetchImpl(`${this.base}/oauth/access_token`, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ client_id: this.cfg.META_APP_ID!, client_secret: this.cfg.metaAppSecret, ...params })
    });
    const b: any = await res.json().catch(() => null);
    if (!res.ok || !b?.access_token) throw new Error('Meta ni potrdila prijave.');
    return b.access_token;
  }
  async exchangeCode(code: string) {
    const short = await this.token({ code, redirect_uri: this.redirectUri });
    return this.token({ grant_type: 'fb_exchange_token', fb_exchange_token: short });
  }
  async pages(userToken: string): Promise<MetaPage[]> {
    const out: MetaPage[] = [];
    let after: string | undefined;
    for (let i = 0; i < 10; i++) {
      const r = await this.call<any>('GET', 'me/accounts', userToken, { fields: 'id,name,access_token,instagram_business_account{id,username}', limit: 100, ...(after ? { after } : {}) });
      for (const p of r.data ?? []) if (p.access_token) out.push({ id: p.id, name: p.name, token: p.access_token, igId: p.instagram_business_account?.id ?? null, igUsername: p.instagram_business_account?.username ?? null });
      after = r.paging?.next ? r.paging.cursors?.after : undefined;
      if (!after) break;
    }
    return out;
  }
  async subscribe(p: MetaPage) { await this.call('POST', `${p.id}/subscribed_apps`, p.token, { subscribed_fields: 'feed,messages,message_echoes' }); }
  async unsubscribe(pageId: string, token: string) { await this.call('DELETE', `${pageId}/subscribed_apps`, token); }
  async profile(platform: 'facebook' | 'instagram', id: string, token: string) {
    try {
      const r = await this.call<any>('GET', encodeURIComponent(id), token, { fields: platform === 'facebook' ? 'first_name,last_name,profile_pic' : 'name,username,profile_pic' });
      return { name: r.name ?? ([r.first_name, r.last_name].filter(Boolean).join(' ') || null), username: r.username ?? null, avatar: r.profile_pic ?? null };
    } catch { return null; } // ime je dodatek, ne pogoj
  }
  async post(platform: 'facebook' | 'instagram', id: string, token: string) {
    try {
      const r = await this.call<any>('GET', encodeURIComponent(id), token, { fields: platform === 'facebook' ? 'message,permalink_url' : 'caption,permalink' });
      return { text: r.message ?? r.caption ?? null, url: r.permalink_url ?? r.permalink ?? null };
    } catch { return null; }
  }
}

/** Demo: nič ne zapusti računalnika. */
export class FakeApi implements MetaApi {
  sent: SendInput[] = [];
  next: SendResult | null = null;
  private n = 0;
  async send(i: SendInput): Promise<SendResult> { this.sent.push(i); const r = this.next ?? { kind: 'sent' as const, id: `demo-${Date.now()}-${++this.n}` }; this.next = null; return r; }
  loginUrl(state: string) { return `/api/meta/callback?code=demo&state=${encodeURIComponent(state)}`; }
  async exchangeCode() { return 'demo-user-token'; }
  async pages(): Promise<MetaPage[]> { return [{ id: 'demo-page', name: 'Demo stran', token: 'demo-page-token', igId: 'demo-ig', igUsername: 'demo.stran' }]; }
  async subscribe() { /* demo */ }
  async unsubscribe() { /* demo */ }
  async profile() { return null; }
  async post() { return null; }
}

import { hmacHex } from '../core/crypto.js';
import type { Config } from '../core/config.js';
import type { InboundEvent } from './webhook.js';
import { dedupeKeyOf } from './webhook.js';

export type SendResult =
  | { kind: 'sent'; id: string }
  /** Meta je zahtevo zanesljivo zavrnila. */
  | { kind: 'failed'; reason: string }
  /** Ne vemo, ali je bilo poslano. Nikoli ne pošiljaj znova brez preverjanja. */
  | { kind: 'unknown' };

export interface SendInput { platform: 'facebook' | 'instagram'; kind: 'comment' | 'dm'; pageId: string; target: string; text: string; token: string }
export interface MetaPage { id: string; name: string; token: string; igId: string | null; igUsername: string | null }
export interface PublishInput { platform: 'facebook' | 'instagram'; accountId: string; token: string; text: string; imageUrl: string | null }
export type Metrics = Record<'reach' | 'views' | 'reactions' | 'comments' | 'shares', number | null>;
export interface AdAccount { id: string; name: string; currency: string }
export interface AdRow { id: string; name: string; status: string; spend: number; impressions: number; clicks: number; leads: number | null }
export interface AdReport { campaigns: AdRow[]; days: { date: string; spend: number; clicks: number }[] }
/** tag je naključen del imena kampanje; po njem kampanjo najdemo tudi, če odgovor Mete ni prispel. */
export interface AdInput {
  accountId: string; token: string; pageId: string; instagramId: string | null; name: string; tag: string;
  creative: { kind: 'new'; text: string; headline: string; link: string; image: Buffer } | { kind: 'post'; postId: string };
  countries: string[]; ageMin: number; ageMax: number; payor: string; beneficiary: string; budget: number; startAt: Date | null; endAt: Date;
}
export interface AdIds { campaignId: string; adsetId: string; adId: string }
export type AdResult = { kind: 'sent'; ids: AdIds } | { kind: 'failed'; reason: string } | { kind: 'unknown' };
/** none: kampanje z ustreznim imenom ni. */
export type AdState = 'active' | 'paused' | 'none';
export interface PagePost { id: string; text: string; url: string | null; at: string }
/** Komentar, prebran s strani; enak dogodek kot pri webhooku, z objavo. */
export interface PulledComment { event: InboundEvent; postText: string | null; postUrl: string | null }
export interface MetaApi {
  send(i: SendInput): Promise<SendResult>;
  loginUrl(state: string, scopes: readonly string[]): string;
  exchangeCode(code: string): Promise<{ token: string; expiresAt: Date | null }>;
  publish(i: PublishInput): Promise<SendResult>;
  metrics(platform: 'facebook' | 'instagram', id: string, token: string): Promise<{ metrics: Metrics; url: string | null }>;
  comments(i: { platform: 'facebook' | 'instagram'; accountId: string; username: string | null; token: string; since: Date }): Promise<PulledComment[]>;
  adAccounts(token: string): Promise<AdAccount[]>;
  adReport(accountId: string, token: string, days: number): Promise<AdReport>;
  adCreate(i: AdInput, onCampaign: (id: string) => Promise<void>): Promise<AdResult>;
  adFind(accountId: string, token: string, campaignId: string | null, tag: string): Promise<{ state: AdState; id: string | null }>;
  adSetState(campaignId: string, token: string, to: 'ACTIVE' | 'PAUSED' | 'DELETED'): Promise<void>;
  adSetBudget(adsetId: string, token: string, budget: number): Promise<void>;
  pagePosts(pageId: string, token: string): Promise<PagePost[]>;
  pages(userToken: string): Promise<MetaPage[]>;
  subscribe(page: MetaPage): Promise<void>;
  unsubscribe(pageId: string, token: string): Promise<void>;
  profile(platform: 'facebook' | 'instagram', id: string, token: string): Promise<{ name: string | null; username: string | null; avatar: string | null } | null>;
  post(platform: 'facebook' | 'instagram', id: string, token: string): Promise<{ text: string | null; url: string | null } | null>;
}

const WINDOW = new Set([2018278, 2534022, 2018065]);
const GONE = new Set([551, 2018001]);
interface GraphErr { code?: number; error_subcode?: number; message?: string; error_user_title?: string; error_user_msg?: string }

export function explainError(e: GraphErr): string {
  if (e.error_subcode && WINDOW.has(e.error_subcode)) return 'Minilo je več kot 24 ur od zadnjega sporočila osebe, zato Meta odgovora ne dovoli.';
  if (e.code && GONE.has(e.code)) return 'Oseba trenutno ne sprejema sporočil.';
  if (e.code === 190 || e.code === 102) return 'Povezava s stranjo je potekla. Lastnik jo mora obnoviti v Nastavitvah.';
  if (e.code === 10 || (e.code && e.code >= 200 && e.code < 300)) return 'Aplikacija nima dovoljenja za to dejanje.';
  if (e.code === 100 && e.error_subcode === 33) return 'Komentar je bil medtem izbrisan ali ni več viden.';
  if (e.code && [4, 17, 32, 613, 80001, 80002, 80006].includes(e.code)) return 'Meta začasno omejuje število zahtev. Poskusite čez nekaj minut.';
  return `Meta je zahtevo zavrnila (koda ${e.code ?? '?'}).`;
}

/** Pri oglasih Metina razlaga pove, katero polje je treba popraviti. */
export function explainAdError(e: GraphErr): string {
  if (e.error_subcode === 1885183) return 'Dokler aplikacija v Meti ni objavljena (Live), nove vsebine ni mogoče oglaševati. Izberite obstoječo objavo, ki ni bila objavljena iz te aplikacije.';
  if (e.error_user_msg) return `Meta: ${e.error_user_msg}`.slice(0, 400);
  if (e.code === 190 || e.code === 102) return 'Povezava z oglasnim računom je potekla. Lastnik jo mora obnoviti v Nastavitvah.';
  if (e.code === 10 || (e.code && e.code >= 200 && e.code < 300)) return 'Aplikacija nima dovoljenja za ustvarjanje oglasov. V Nastavitvah znova povežite oglasni račun.';
  return explainError(e);
}

export class GraphApi implements MetaApi {
  private readonly base: string;
  constructor(private readonly cfg: Config, private readonly fetchImpl: typeof fetch = fetch) {
    this.base = `https://graph.facebook.com/${cfg.META_GRAPH_VERSION}`;
  }
  private proof(token: string) { return hmacHex(token, this.cfg.metaAppSecret); }

  /** Žeton gre vedno v glavo, nikoli v naslov. En poskus, brez samodejnega ponavljanja. */
  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, token: string, params: Record<string, unknown> = {}, timeout = 15_000): Promise<T> {
    const url = new URL(`${this.base}/${path}`);
    url.searchParams.set('appsecret_proof', this.proof(token));
    if (method !== 'POST') for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const res = await this.fetchImpl(url, {
      method, headers: { authorization: `Bearer ${token}`, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      ...(method === 'POST' ? { body: JSON.stringify(params) } : {}), signal: AbortSignal.timeout(timeout)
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
  loginUrl(state: string, scopes: readonly string[]) {
    const u = new URL(`https://www.facebook.com/${this.cfg.META_GRAPH_VERSION}/dialog/oauth`);
    u.searchParams.set('client_id', this.cfg.META_APP_ID!);
    u.searchParams.set('redirect_uri', this.redirectUri);
    u.searchParams.set('state', state);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', scopes.join(','));
    return u.toString();
  }
  /** Skrivnost aplikacije gre v telo zahteve, da je ni v dnevnikih naslovov. */
  private async token(params: Record<string, string>): Promise<{ token: string; expiresAt: Date | null }> {
    const res = await this.fetchImpl(`${this.base}/oauth/access_token`, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ client_id: this.cfg.META_APP_ID!, client_secret: this.cfg.metaAppSecret, ...params })
    });
    const b: any = await res.json().catch(() => null);
    if (!res.ok || !b?.access_token) throw new Error('Meta ni potrdila prijave.');
    return { token: b.access_token, expiresAt: Number(b.expires_in) > 0 ? new Date(Date.now() + Number(b.expires_in) * 1000) : null };
  }
  async exchangeCode(code: string) {
    const short = await this.token({ code, redirect_uri: this.redirectUri });
    return this.token({ grant_type: 'fb_exchange_token', fb_exchange_token: short.token });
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

  /** Vrne neznan izid samo, kadar je objava morda nastala. */
  private outcome(e: any): SendResult {
    return e.graph && e.status < 500 && e.graph.code !== 1 && e.graph.code !== 2 ? { kind: 'failed', reason: explainError(e.graph) } : { kind: 'unknown' };
  }
  async publish(i: PublishInput): Promise<SendResult> {
    const acc = encodeURIComponent(i.accountId);
    if (i.platform === 'facebook') {
      try {
        const r = i.imageUrl ? await this.call<any>('POST', `${acc}/photos`, i.token, { url: i.imageUrl, caption: i.text }) : await this.call<any>('POST', `${acc}/feed`, i.token, { message: i.text });
        const id = r?.post_id ?? r?.id;
        return id ? { kind: 'sent', id: String(id) } : { kind: 'unknown' };
      } catch (e) { return this.outcome(e); }
    }
    // Instagram: priprava še ni objava, zato je napaka tu vedno varna za nov poskus.
    let container: string;
    try {
      container = (await this.call<any>('POST', `${acc}/media`, i.token, { image_url: i.imageUrl, caption: i.text })).id;
      if (!container) throw new Error('Instagram ni sprejel slike.');
      for (let n = 0; ; n++) {
        const s = (await this.call<any>('GET', encodeURIComponent(container), i.token, { fields: 'status_code' })).status_code;
        if (s === 'FINISHED') break;
        if (s === 'ERROR' || s === 'EXPIRED' || n >= 12) throw new Error('Instagram slike ni mogel obdelati.');
        await new Promise((r) => setTimeout(r, 2000));
      }
    } catch (e: any) { return { kind: 'failed', reason: e.graph ? explainError(e.graph) : String(e.message).startsWith('Instagram') ? e.message : 'Instagram trenutno ni dosegljiv.' }; }
    try {
      const r = await this.call<any>('POST', `${acc}/media_publish`, i.token, { creation_id: container });
      return r?.id ? { kind: 'sent', id: String(r.id) } : { kind: 'unknown' };
    } catch (e) { return this.outcome(e); }
  }

  /** Manjkajoč podatek ostane null in se nikoli ne pokaže kot 0. */
  async metrics(platform: 'facebook' | 'instagram', id: string, token: string) {
    const num = (v: unknown) => (typeof v === 'number' ? v : null), oid = encodeURIComponent(id);
    const insight = async (metric: string): Promise<number | null> => {
      try { const d = (await this.call<any>('GET', `${oid}/insights`, token, { metric })).data?.[0]; return num(d?.values?.[0]?.value ?? d?.total_value?.value); } catch { return null; }
    };
    if (platform === 'facebook') {
      const p = await this.call<any>('GET', oid, token, { fields: 'permalink_url,shares,reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count)' });
      const [reach, views] = await Promise.all([insight('post_total_media_view_unique'), insight('post_media_view')]);
      return { url: p.permalink_url ?? null, metrics: { reach, views, reactions: num(p.reactions?.summary?.total_count), comments: num(p.comments?.summary?.total_count), shares: num(p.shares?.count) } };
    }
    const p = await this.call<any>('GET', oid, token, { fields: 'permalink,like_count,comments_count' });
    const [reach, views, shares] = await Promise.all([insight('reach'), insight('views'), insight('shares')]);
    return { url: p.permalink ?? null, metrics: { reach, views, reactions: num(p.like_count), comments: num(p.comments_count), shares } };
  }

  async comments(i: { platform: 'facebook' | 'instagram'; accountId: string; username: string | null; token: string; since: Date }): Promise<PulledComment[]> {
    const out: PulledComment[] = [];
    const add = (c: any, post: any, parentId: string | null) => {
      const at = new Date(c.created_time ?? c.timestamp);
      if (!c.id || Number.isNaN(at.getTime()) || at < i.since) return;
      const from = c.from ?? {}, fb = i.platform === 'facebook';
      const event = {
        platform: i.platform, accountId: i.accountId, kind: 'comment' as const, action: 'new' as const, externalId: String(c.id), parentId, postId: String(post.id),
        senderId: from.id ? String(from.id) : null, recipientId: null, senderName: fb ? from.name ?? null : null, senderUsername: fb ? null : from.username ?? c.username ?? null,
        text: c.message ?? c.text ?? null, hasAttachment: !!c.attachment, own: from.id === i.accountId || (!fb && !!i.username && (from.username ?? c.username) === i.username), at
      };
      out.push({ event: { ...event, dedupeKey: dedupeKeyOf(event) }, postText: post.message ?? post.caption ?? null, postUrl: post.permalink_url ?? post.permalink ?? null });
    };
    if (i.platform === 'facebook') {
      const r = await this.call<any>('GET', `${encodeURIComponent(i.accountId)}/feed`, i.token, { limit: 25, fields: 'id,message,permalink_url,comments.filter(stream).order(reverse_chronological).limit(100){id,message,from,created_time,parent{id},attachment}' });
      for (const p of r.data ?? []) for (const c of p.comments?.data ?? []) add(c, p, c.parent?.id ?? null);
    } else {
      const r = await this.call<any>('GET', `${encodeURIComponent(i.accountId)}/media`, i.token, { limit: 25, fields: 'id,caption,permalink,comments.limit(50){id,text,username,from,timestamp,replies.limit(50){id,text,username,from,timestamp}}' });
      for (const p of r.data ?? []) for (const c of p.comments?.data ?? []) { add(c, p, null); for (const x of c.replies?.data ?? []) add(x, p, c.id); }
    }
    return out.sort((a, b) => a.event.at.getTime() - b.event.at.getTime());
  }

  async adAccounts(token: string): Promise<AdAccount[]> {
    const r = await this.call<any>('GET', 'me/adaccounts', token, { fields: 'account_id,name,currency', limit: 200 });
    return (r.data ?? []).map((a: any) => ({ id: String(a.account_id), name: a.name ?? a.account_id, currency: a.currency ?? 'EUR' }));
  }
  async adReport(accountId: string, token: string, days: number): Promise<AdReport> {
    const acc = `act_${encodeURIComponent(accountId)}`, day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    const time_range = JSON.stringify({ since: day(days), until: day(1) });
    const all = async (path: string, params: Record<string, unknown>) => {
      const rows: any[] = []; let after: string | undefined;
      for (let n = 0; n < 10; n++) { const r = await this.call<any>('GET', path, token, { ...params, limit: 200, ...(after ? { after } : {}) }); rows.push(...(r.data ?? [])); after = r.paging?.next ? r.paging.cursors?.after : undefined; if (!after) break; }
      return rows;
    };
    const [camps, ins, daily] = await Promise.all([
      all(`${acc}/campaigns`, { fields: 'id,name,effective_status' }),
      all(`${acc}/insights`, { level: 'campaign', time_range, fields: 'campaign_id,campaign_name,spend,impressions,inline_link_clicks,actions' }),
      all(`${acc}/insights`, { level: 'account', time_range, time_increment: 1, fields: 'spend,inline_link_clicks' })
    ]);
    const status = new Map(camps.map((c) => [c.id, c.effective_status]));
    return {
      campaigns: ins.map((x) => { const lead = (x.actions ?? []).find((a: any) => a.action_type === 'lead'); return { id: x.campaign_id, name: x.campaign_name, status: status.get(x.campaign_id) ?? 'UNKNOWN', spend: Number(x.spend ?? 0), impressions: Number(x.impressions ?? 0), clicks: Number(x.inline_link_clicks ?? 0), leads: lead ? Number(lead.value) : null }; }).sort((a, b) => b.spend - a.spend),
      days: daily.map((d) => ({ date: d.date_start, spend: Number(d.spend ?? 0), clicks: Number(d.inline_link_clicks ?? 0) }))
    };
  }

  async pagePosts(pageId: string, token: string): Promise<PagePost[]> {
    const r = await this.call<any>('GET', `${encodeURIComponent(pageId)}/published_posts`, token, { limit: 30, fields: 'id,message,permalink_url,created_time,is_eligible_for_promotion' });
    return (r.data ?? []).filter((p: any) => p.is_eligible_for_promotion !== false).map((p: any) => ({ id: String(p.id), text: String(p.message ?? '').slice(0, 300), url: p.permalink_url ?? null, at: p.created_time }));
  }
  /**
   * Vse nastane pod ustavljeno kampanjo, zato se do zadnjega koraka ne more porabiti nič.
   * Kampanjo vključi šele zadnji klic; le njegov izid je lahko neznan in takrat stanje preberemo.
   */
  async adCreate(i: AdInput, onCampaign: (id: string) => Promise<void>): Promise<AdResult> {
    const acc = `act_${encodeURIComponent(i.accountId)}`, post = async (path: string, body: Record<string, unknown>, timeout?: number) => {
      const r = await this.call<any>('POST', path, i.token, body, timeout); return r;
    };
    const idOf = (r: any) => { if (!r?.id) throw new Error('brez id'); return String(r.id); };
    const isPost = i.creative.kind === 'post', name = `${i.name} [${i.tag}]`;
    let campaignId: string | null = null, adsetId: string, adId: string;
    try {
      let hash: string | undefined;
      if (i.creative.kind === 'new') {
        const r = await post(`${acc}/adimages`, { bytes: i.creative.image.toString('base64') }, 60_000);
        hash = (Object.values(r?.images ?? {})[0] as any)?.hash; if (!hash) throw new Error('brez slike');
      }
      campaignId = idOf(await post(`${acc}/campaigns`, { name, objective: isPost ? 'OUTCOME_ENGAGEMENT' : 'OUTCOME_TRAFFIC', status: 'PAUSED', special_ad_categories: [], is_adset_budget_sharing_enabled: false }, 30_000));
      await onCampaign(campaignId);
      adsetId = idOf(await post(`${acc}/adsets`, {
        name, campaign_id: campaignId, status: 'ACTIVE', lifetime_budget: i.budget, billing_event: 'IMPRESSIONS', bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        optimization_goal: isPost ? 'POST_ENGAGEMENT' : 'LINK_CLICKS', ...(isPost ? { destination_type: 'ON_POST' } : {}),
        ...(i.startAt ? { start_time: i.startAt.toISOString() } : {}), end_time: i.endAt.toISOString(), dsa_payor: i.payor, dsa_beneficiary: i.beneficiary,
        targeting: { geo_locations: { countries: i.countries }, age_min: i.ageMin, age_max: i.ageMax, targeting_automation: { advantage_audience: 0 }, publisher_platforms: i.instagramId ? ['facebook', 'instagram'] : ['facebook'] }
      }, 30_000));
      const creative = i.creative.kind === 'post' ? { object_story_id: i.creative.postId, ...(i.instagramId ? { instagram_user_id: i.instagramId } : {}) }
        : { object_story_spec: { page_id: i.pageId, ...(i.instagramId ? { instagram_user_id: i.instagramId } : {}), link_data: { link: i.creative.link, message: i.creative.text, name: i.creative.headline, image_hash: hash, call_to_action: { type: 'LEARN_MORE', value: { link: i.creative.link } } } } };
      const creativeId = idOf(await post(`${acc}/adcreatives`, { name, ...creative }, 30_000));
      adId = idOf(await post(`${acc}/ads`, { name, adset_id: adsetId, creative: { creative_id: creativeId }, status: 'ACTIVE' }, 30_000));
    } catch (e: any) {
      if (campaignId) await this.adSetState(campaignId, i.token, 'DELETED').catch(() => undefined); // ostane kvečjemu ustavljena kampanja
      return { kind: 'failed', reason: e.graph ? explainAdError(e.graph) : 'Meta ni odgovorila pravočasno. Oglas ni bil vključen, poskusite znova.' };
    }
    const ids = { campaignId, adsetId, adId };
    try { await this.adSetState(campaignId, i.token, 'ACTIVE'); return { kind: 'sent', ids }; } catch (e: any) {
      if (this.outcome(e).kind === 'failed') { await this.adSetState(campaignId, i.token, 'DELETED').catch(() => undefined); return { kind: 'failed', reason: explainAdError(e.graph) }; }
      const now = await this.adFind(i.accountId, i.token, campaignId, i.tag).catch(() => null);
      return now?.state === 'active' ? { kind: 'sent', ids } : { kind: 'unknown' };
    }
  }
  async adFind(accountId: string, token: string, campaignId: string | null, tag: string): Promise<{ state: AdState; id: string | null }> {
    const state = (s: unknown): AdState => (s === 'ACTIVE' ? 'active' : s === 'PAUSED' ? 'paused' : 'none');
    if (campaignId) { const r = await this.call<any>('GET', encodeURIComponent(campaignId), token, { fields: 'status' }); return { state: state(r.status), id: campaignId }; }
    const r = await this.call<any>('GET', `act_${encodeURIComponent(accountId)}/campaigns`, token, { fields: 'id,status', filtering: JSON.stringify([{ field: 'name', operator: 'CONTAIN', value: tag }]) });
    const c = r.data?.[0]; return c ? { state: state(c.status), id: String(c.id) } : { state: 'none', id: null };
  }
  async adSetState(campaignId: string, token: string, to: 'ACTIVE' | 'PAUSED' | 'DELETED') { await this.adCall(campaignId, token, { status: to }); }
  async adSetBudget(adsetId: string, token: string, budget: number) { await this.adCall(adsetId, token, { lifetime_budget: budget }); }
  private async adCall(id: string, token: string, body: Record<string, unknown>) {
    try { await this.call('POST', encodeURIComponent(id), token, body, 30_000); } catch (e: any) { if (e.graph) e.message = explainAdError(e.graph); throw e; }
  }
}

/** Demo: nič ne zapusti računalnika. */
export class FakeApi implements MetaApi {
  sent: SendInput[] = [];
  next: SendResult | null = null;
  private n = 0;
  async send(i: SendInput): Promise<SendResult> { this.sent.push(i); const r = this.next ?? { kind: 'sent' as const, id: `demo-${Date.now()}-${++this.n}` }; this.next = null; return r; }
  loginUrl(state: string, _scopes: readonly string[]) { return `/api/meta/callback?code=demo&state=${encodeURIComponent(state)}`; }
  async exchangeCode() { return { token: 'demo-user-token', expiresAt: null }; }
  published: PublishInput[] = [];
  pulled: PulledComment[] = [];
  async publish(i: PublishInput): Promise<SendResult> { this.published.push(i); const r = this.next ?? { kind: 'sent' as const, id: `demo-post-${Date.now()}-${++this.n}` }; this.next = null; return r; }
  async metrics() { return { metrics: { reach: 1240, views: 1980, reactions: 46, comments: 7, shares: null }, url: null }; }
  async comments() { return this.pulled; }
  async adAccounts(): Promise<AdAccount[]> { return [{ id: '1000', name: 'Demo oglasni račun', currency: 'EUR' }]; }
  async adReport(_a: string, _t: string, days: number): Promise<AdReport> {
    const c = (id: string, name: string, status: string, s: number, im: number, cl: number, leads: number | null): AdRow => ({ id, name, status, spend: +(s * days).toFixed(2), impressions: im * days, clicks: cl * days, leads: leads === null ? null : leads * days });
    return { campaigns: [c('1', 'Sončne elektrarne – vloge', 'ACTIVE', 9.4, 2100, 41, 2), c('2', 'Toplotne črpalke', 'ACTIVE', 6.1, 1900, 12, 1), c('3', 'Prepoznavnost', 'PAUSED', 2.2, 1500, 9, null)],
      days: Array.from({ length: days }, (_, n) => ({ date: new Date(Date.now() - (days - n) * 86_400_000).toISOString().slice(0, 10), spend: +(17.7 + 4 * Math.sin(n / 2)).toFixed(2), clicks: Math.round(62 + 14 * Math.sin(n / 3)) })) };
  }
  ads: AdInput[] = [];
  adCalls: string[] = [];
  nextAd: AdResult | null = null;
  adNow: AdState = 'active';
  async adCreate(i: AdInput, onCampaign: (id: string) => Promise<void>): Promise<AdResult> {
    this.ads.push(i); const n = ++this.n; await onCampaign(`demo-c${n}`);
    const r = this.nextAd ?? { kind: 'sent' as const, ids: { campaignId: `demo-c${n}`, adsetId: `demo-s${n}`, adId: `demo-a${n}` } }; this.nextAd = null; return r;
  }
  async adFind(_a: string, _t: string, campaignId: string | null) { return { state: this.adNow, id: campaignId }; }
  async adSetState(id: string, _t: string, to: string) { this.adCalls.push(`${id}:${to}`); }
  async adSetBudget(id: string, _t: string, budget: number) { this.adCalls.push(`${id}:${budget}`); }
  async pagePosts(): Promise<PagePost[]> { return [{ id: 'demo-page_1', text: 'Kako do sončne elektrarne v treh korakih', url: null, at: new Date().toISOString() }]; }
  async pages(): Promise<MetaPage[]> { return [{ id: 'demo-page', name: 'Demo stran', token: 'demo-page-token', igId: 'demo-ig', igUsername: 'demo.stran' }]; }
  async subscribe() { /* demo */ }
  async unsubscribe() { /* demo */ }
  async profile() { return null; }
  async post() { return null; }
}

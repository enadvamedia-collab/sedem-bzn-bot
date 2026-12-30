import { XMLParser } from 'fast-xml-parser';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import type { Db } from '../db/db.js';
import { AppError } from './errors.js';
import type { Ctx } from './inbox.js';
import { foldText } from './text.js';

/** Naslov vira vpiše uporabnik, zato strežnik nikoli ne sme brati notranjega omrežja. */
// Ločena seznama: Node pravilo ::ffff:0:0/96 uporabi tudi za vse naslove IPv4.
const blocked = new BlockList(), blocked6 = new BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]] as const) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked6.addSubnet(a, p, 'ipv6');
export const isPublicIp = (ip: string) => { const v = isIP(ip); return v === 4 ? !blocked.check(ip, 'ipv4') : v === 6 ? !blocked6.check(ip, 'ipv6') : false; };
async function assertPublic(u: URL) {
  if (u.protocol !== 'https:' || u.username || (u.port && u.port !== '443')) throw new AppError(400, 'Vir mora biti običajen naslov https.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const ips = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (!ips.length || !ips.every((x) => isPublicIp(x.address))) throw new AppError(400, 'Tega naslova ni mogoče brati.');
}
export type FetchText = (url: string) => Promise<string>;
export const fetchFeed: FetchText = async (url) => {
  let u = new URL(url);
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(u);
    const r = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(12_000), headers: { 'user-agent': 'SedemBot/1.0 (+https://sedem.biz)', accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' } });
    const loc = r.headers.get('location');
    if (r.status >= 300 && r.status < 400 && loc) { u = new URL(loc, u); continue; }
    if (!r.ok) throw new AppError(502, `Vir je vrnil napako ${r.status}.`);
    const chunks: Uint8Array[] = []; let size = 0;
    for await (const c of r.body as any) { size += c.length; if (size > 3_000_000) throw new AppError(502, 'Vir je prevelik.'); chunks.push(c); }
    return Buffer.concat(chunks).toString('utf8');
  }
  throw new AppError(502, 'Vir prevečkrat preusmeri.');
};

export interface FeedItem { url: string; title: string; summary: string; at: Date }
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@', processEntities: true, htmlEntities: true, trimValues: true });
const list = (v: unknown): any[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const text = (v: any): string => String(typeof v === 'object' && v ? v['#text'] ?? '' : v ?? '').replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160);/g, ' ').replace(/&quot;|&#34;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&#(\d{2,6});/g, (_, n) => String.fromCodePoint(Math.min(+n, 0x10ffff))).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
export function parseFeed(xml: string): { title: string; items: FeedItem[] } {
  let d: any; try { d = parser.parse(xml); } catch { throw new AppError(400, 'Naslov ni vir RSS.'); }
  const root = d.rss?.channel ?? d.feed ?? d['rdf:RDF'];
  if (!root) throw new AppError(400, 'Naslov ni vir RSS.');
  const items = list(root.item ?? d['rdf:RDF']?.item ?? root.entry).slice(0, 300).flatMap((i): FeedItem[] => {
    const link = typeof i.link === 'string' ? i.link : list(i.link).find((l) => !l['@rel'] || l['@rel'] === 'alternate')?.['@href'] ?? text(i.guid);
    const at = new Date(text(i.pubDate ?? i.published ?? i.updated ?? i['dc:date']) || Date.now());
    if (!/^https?:\/\//.test(link ?? '')) return [];
    return [{ url: link.slice(0, 1000), title: text(i.title).slice(0, 300), summary: text(i.description ?? i.summary ?? i.content).slice(0, 400), at: Number.isNaN(at.getTime()) || at.getTime() > Date.now() ? new Date() : at }];
  });
  return { title: text(root.title ?? d['rdf:RDF']?.channel?.title).slice(0, 100), items };
}

/** Beseda se ujame tudi v sklonu: »Borzen« najde Borzena in Borzenu. Vse besede ključne fraze morajo biti prisotne zapored. */
export function matches(keyword: string, content: string): boolean {
  const split = (s: string) => foldText(s).split(/[^a-z0-9]+/).filter(Boolean), k = split(keyword), t = split(content);
  if (!k.length) return false;
  const eq = (w: string, x: string | undefined) => x !== undefined && (x === w || (w.length >= 4 && x.startsWith(w) && x.length <= w.length + 4));
  return t.some((_, i) => k.every((w, j) => eq(w, t[i + j])));
}

let running: Promise<{ added: number; failed: string[] }> | null = null;
export const syncMentions = (ctx: Ctx, read: FetchText = fetchFeed) => (running ??= run(ctx.db, read).finally(() => { running = null; }));
async function run(db: Db, read: FetchText) {
  const words = (await db.query('SELECT word FROM mention_keywords ORDER BY created_at')).rows.map((r) => r.word as string), failed: string[] = []; let added = 0;
  const oldest = Date.now() - 365 * 86_400_000;
  for (const s of (await db.query('SELECT * FROM mention_sources ORDER BY name')).rows) {
    try {
      for (const i of parseFeed(await read(s.url)).items) {
        const hit = i.at.getTime() > oldest && words.find((w) => matches(w, `${i.title} ${i.summary}`));
        if (hit) added += (await db.query('INSERT INTO mentions (source_id, url, title, summary, keyword, published_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (url) DO NOTHING RETURNING id', [s.id, i.url, i.title, i.summary, hit, i.at])).rows.length;
      }
      await db.query('UPDATE mention_sources SET last_ok = now(), last_error = NULL WHERE id = $1', [s.id]);
    } catch (e) { failed.push(s.name); await db.query('UPDATE mention_sources SET last_error = $2 WHERE id = $1', [s.id, e instanceof AppError ? e.message : 'Vir ni dosegljiv.']); }
  }
  return { added, failed };
}

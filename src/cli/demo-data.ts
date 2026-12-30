import type { Ctx } from '../core/inbox.js';
import { enrich, ingest } from '../core/inbox.js';
import { encrypt } from '../core/crypto.js';
import { parseWebhook } from '../meta/webhook.js';

/** Vse osebe, vprašanja in podatki so izmišljeni. */
export async function seedDemo(ctx: Ctx): Promise<void> {
  const { db, cfg } = ctx;
  if ((await db.query('SELECT 1 FROM connections LIMIT 1')).rows.length) return;
  await db.query('INSERT INTO connections (page_id, page_name, page_token_enc, ig_id, ig_username) VALUES ($1,$2,$3,$4,$5)', ['demo-page', 'Demo stran', encrypt('demo-page-token', cfg.encryptionKey), 'demo-ig', 'demo.stran']);
  for (const [t, s, b] of [
    ['Oddaja vloge', 'Kje in kako', 'Vlogo oddate prek spletnega obrazca na naši strani. Obrazec je v razdelku Javni pozivi.'],
    ['Oddaja vloge', 'Trajanje obravnave', 'Obravnava popolne vloge praviloma traja do 60 dni. O odločitvi vas obvestimo po e-pošti.'],
    ['Sončne elektrarne', 'Upravičenost', 'Naložba, izvedena pred objavo javnega poziva, praviloma ni upravičena. Točne pogoje določa besedilo posameznega poziva.'],
    ['Toplotne črpalke', 'Upravičenost', 'Vgradnja toplotne črpalke je zajeta v posebnem pozivu. Pred nakupom preverite seznam ustreznih naprav.'],
    ['Stik', 'Delovni čas', 'Po telefonu smo dosegljivi vsak delovnik med 9. in 12. uro.']
  ]) await db.query('INSERT INTO knowledge (title, section, body) VALUES ($1,$2,$3)', [t, s, b]);
  for (const r of ['O upravičenosti posameznega primera ne odločamo v komentarjih; povabimo v zasebno sporočilo.', 'Pritožbe in novinarska vprašanja prevzame odgovorna oseba.']) await db.query('INSERT INTO rules (body) VALUES ($1)', [r]);
  const now = Math.floor(Date.now() / 1000);
  const fb = (n: string, text: string, min: number, i: number) => ({ object: 'page', entry: [{ id: 'demo-page', time: now - min * 60, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: `seed-c${i}`, post_id: 'demo-post', parent_id: 'demo-post', from: { id: `seed-p${i}`, name: n }, message: text, created_time: now - min * 60 } }] }] });
  const ig = (n: string, text: string, min: number, i: number) => ({ object: 'instagram', entry: [{ id: 'demo-ig', time: now - min * 60, changes: [{ field: 'comments', value: { id: `seed-c${i}`, text, from: { id: `seed-p${i}`, username: n }, media: { id: 'demo-media' } } }] }] });
  const dm = (text: string, min: number, i: number) => ({ object: 'page', entry: [{ id: 'demo-page', messaging: [{ sender: { id: `seed-p${i}` }, recipient: { id: 'demo-page' }, timestamp: (now - min * 60) * 1000, message: { mid: `seed-c${i}`, text } }] }] });
  const batch = [
    fb('Marko Novak', 'Elektrarno sem postavil že lani poleti. Ali lahko še vedno zaprosim za subvencijo?', 12, 1),
    dm('Pozdravljeni, koliko časa traja obravnava vloge? Oddal sem jo pred tremi tedni.', 48, 2),
    ig('ana.kovac', 'Kje najdem obrazec za oddajo vloge?', 75, 3),
    ig('maja_krajnc', 'Ali velja tudi za toplotne črpalke?', 130, 4),
    fb('Petra Zupan', 'Tretjič kličem in se nihče ne oglasi. Kdaj ste sploh dosegljivi?', 300, 5)
  ];
  for (const p of batch) for (const e of parseWebhook(p).events) { const id = await ingest(ctx, e); if (id) await enrich(ctx, id); }
  await db.query(`UPDATE contacts SET name = 'Janez Horvat' WHERE external_id = 'seed-p2'`);
  await db.query(`UPDATE conversations SET post_text = 'Odprt je nov javni poziv za sofinanciranje sončnih elektrarn za gospodinjstva.' WHERE kind = 'comment'`);
}

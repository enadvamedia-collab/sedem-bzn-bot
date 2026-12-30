import type { Suggester } from '../ai/suggest.js';
import type { Db, Q } from '../db/db.js';
import type { MetaApi, SendResult } from '../meta/graph.js';
import type { InboundEvent } from '../meta/webhook.js';
import { audit } from './audit.js';
import type { Config } from './config.js';
import { decrypt } from './crypto.js';
import { AppError, notFound } from './errors.js';

const DAY = 86_400_000;
export interface Ctx { db: Db; cfg: Config; meta: MetaApi; ai: Suggester; log: (msg: string, extra?: object) => void }

/** Shrani dogodek natanko enkrat. Vrne ID novega sporočila, ki potrebuje predlog. */
export async function ingest(ctx: Ctx, e: InboundEvent): Promise<string | null> {
  return ctx.db.tx(async (q) => {
    if (!(await q.query('INSERT INTO seen_events (dedupe_key) VALUES ($1) ON CONFLICT DO NOTHING RETURNING dedupe_key', [e.dedupeKey])).rows.length) return null;
    const conn = (await q.query(`SELECT id FROM connections WHERE ${e.platform === 'facebook' ? 'page_id' : 'ig_id'} = $1`, [e.accountId])).rows[0];
    if (!conn) return null; // stran ni povezana s to namestitvijo
    if (e.action !== 'new') { await changeMessage(q, conn.id, e); return null; }
    // Starejše od roka hrambe se sploh ne shrani.
    if (e.at.getTime() < Date.now() - ctx.cfg.RETENTION_MONTHS * 30 * DAY) return null;

    const personId = e.kind === 'dm' ? (e.own ? e.recipientId : e.senderId) : e.own ? null : e.senderId;
    if (e.kind === 'dm' && !personId) return null;
    let threadKey = e.kind === 'dm' ? personId! : e.parentId ?? e.externalId;
    if (e.kind === 'comment' && e.parentId) {
      // Odgovor na odgovor pripada niti prvega komentarja.
      const p = (await q.query(`SELECT c.thread_key FROM messages m JOIN conversations c ON c.id = m.conversation_id
        WHERE c.connection_id = $1 AND c.platform = $2 AND c.kind = 'comment' AND m.external_id = $3`, [conn.id, e.platform, e.parentId])).rows[0];
      if (p) threadKey = p.thread_key;
    }
    let contactId: string | null = null;
    if (personId) {
      contactId = (await q.query(`INSERT INTO contacts (connection_id, platform, external_id, name, username, last_seen_at) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (connection_id, platform, external_id) DO UPDATE SET name = COALESCE(EXCLUDED.name, contacts.name), username = COALESCE(EXCLUDED.username, contacts.username),
          last_seen_at = GREATEST(contacts.last_seen_at, EXCLUDED.last_seen_at) RETURNING id`, [conn.id, e.platform, personId, e.senderName, e.senderUsername, e.at])).rows[0]!.id;
    }
    const conv = (await q.query(`INSERT INTO conversations (connection_id, platform, kind, thread_key, post_id, status, last_message_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
      ON CONFLICT (connection_id, platform, kind, thread_key) DO UPDATE SET last_message_at = GREATEST(conversations.last_message_at, EXCLUDED.last_message_at) RETURNING id`,
      [conn.id, e.platform, e.kind, threadKey, e.postId, e.own ? 'answered' : 'waiting', e.at])).rows[0]!.id;

    if (e.own) {
      // Lasten odgovor: naš (potrdi stanje) ali napisan neposredno na Facebooku/Instagramu.
      const known = (await q.query('SELECT id FROM messages WHERE conversation_id = $1 AND external_id = $2', [conv, e.externalId])).rows[0];
      if (!known) {
        const mine = (await q.query(`UPDATE messages SET external_id = $2, state = 'sent', error = NULL WHERE id = (
          SELECT id FROM messages WHERE conversation_id = $1 AND direction = 'out' AND state IN ('sending','unknown') AND external_id IS NULL AND body = $3 ORDER BY created_at LIMIT 1) RETURNING id`,
          [conv, e.externalId, e.text ?? ''])).rows[0];
        if (!mine) await q.query(`INSERT INTO messages (conversation_id, contact_id, direction, external_id, body, has_attachment, state, created_at) VALUES ($1,NULL,'out',$2,$3,$4,'sent',$5)`,
          [conv, e.externalId, e.text ?? '', e.hasAttachment, e.at]);
      }
      const newer = (await q.query(`SELECT 1 FROM messages WHERE conversation_id = $1 AND direction = 'in' AND NOT deleted AND created_at > $2 LIMIT 1`, [conv, e.at])).rows.length;
      if (!newer) await q.query(`UPDATE conversations SET status = 'answered' WHERE id = $1`, [conv]);
      return null;
    }
    const m = (await q.query(`INSERT INTO messages (conversation_id, contact_id, direction, external_id, body, has_attachment, state, created_at) VALUES ($1,$2,'in',$3,$4,$5,'received',$6)
      ON CONFLICT DO NOTHING RETURNING id`, [conv, contactId, e.externalId, e.text ?? '', e.hasAttachment, e.at])).rows[0];
    if (!m) return null;
    await q.query(`UPDATE conversations SET status = 'waiting' WHERE id = $1`, [conv]);
    return m.id as string;
  });
}

async function changeMessage(q: Q, connId: string, e: InboundEvent) {
  const m = (await q.query(`SELECT m.id, m.conversation_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
    WHERE c.connection_id = $1 AND c.platform = $2 AND m.external_id = $3`, [connId, e.platform, e.externalId])).rows[0];
  if (!m) return;
  await q.query('DELETE FROM suggestions WHERE message_id = $1', [m.id]);
  if (e.action === 'edit') { await q.query('UPDATE messages SET body = $2 WHERE id = $1', [m.id, e.text ?? '']); return; }
  // Izbris na omrežju pomeni izbris besedila tudi pri nas.
  await q.query(`UPDATE messages SET body = '', deleted = true, has_attachment = false WHERE id = $1`, [m.id]);
  const open = (await q.query(`SELECT direction FROM messages WHERE conversation_id = $1 AND NOT deleted ORDER BY created_at DESC LIMIT 1`, [m.conversation_id])).rows[0];
  if (open?.direction !== 'in') await q.query(`UPDATE conversations SET status = 'closed' WHERE id = $1 AND status = 'waiting'`, [m.conversation_id]);
}

/** Predlog, ime in objava so dodatki: napaka tu nikoli ne sme izgubiti sporočila. */
export async function enrich(ctx: Ctx, messageId: string): Promise<void> {
  const r = (await ctx.db.query(`SELECT c.id AS conv, c.platform, c.kind, c.post_id, c.post_text, ct.id AS contact, ct.external_id, ct.name, ct.username, n.page_token_enc
    FROM messages m JOIN conversations c ON c.id = m.conversation_id JOIN connections n ON n.id = c.connection_id LEFT JOIN contacts ct ON ct.id = m.contact_id WHERE m.id = $1`, [messageId])).rows[0];
  if (!r) return;
  const token = decrypt(r.page_token_enc, ctx.cfg.encryptionKey);
  if (r.kind === 'dm' && r.contact && !r.name && !r.username) {
    const p = await ctx.meta.profile(r.platform, r.external_id, token);
    if (p) await ctx.db.query('UPDATE contacts SET name = $2, username = $3, avatar_url = $4 WHERE id = $1', [r.contact, p.name, p.username, p.avatar]);
  }
  if (r.kind === 'comment' && r.post_id && r.post_text === null) {
    const p = await ctx.meta.post(r.platform, r.post_id, token);
    if (p) await ctx.db.query('UPDATE conversations SET post_text = $2, post_url = $3 WHERE id = $1', [r.conv, (p.text ?? '').slice(0, 500), p.url]);
  }
  await suggest(ctx, r.conv).catch((e) => ctx.log('predlog ni uspel', { error: String(e?.message ?? e).slice(0, 120) }));
}

export async function suggest(ctx: Ctx, conversationId: string): Promise<boolean> {
  const conv = (await ctx.db.query('SELECT kind FROM conversations WHERE id = $1', [conversationId])).rows[0];
  if (!conv) throw notFound('Pogovor');
  const msgs = (await ctx.db.query(`SELECT id, direction, body FROM (SELECT * FROM messages WHERE conversation_id = $1 AND NOT deleted ORDER BY created_at DESC LIMIT 12) x ORDER BY created_at`, [conversationId])).rows;
  const last = msgs.at(-1);
  if (!last || last.direction !== 'in' || !last.body.trim()) return false;
  const [knowledge, rules] = await Promise.all([
    ctx.db.query('SELECT id, title, section, body FROM knowledge WHERE active ORDER BY updated_at DESC LIMIT 300'),
    ctx.db.query('SELECT body FROM rules WHERE active ORDER BY created_at')
  ]);
  const s = await ctx.ai.suggest({
    kind: conv.kind, knowledge: knowledge.rows as any, rules: rules.rows.map((r) => r.body),
    thread: msgs.filter((m) => m.body).map((m) => ({ from: m.direction === 'in' ? 'oseba' : 'stran', text: m.body }))
  });
  // Sporočilo je bilo medtem lahko izbrisano; takrat predloga ne shranimo.
  await ctx.db.query(`INSERT INTO suggestions (message_id, body, confidence, note, sources, provider) SELECT m.id,$2,$3,$4,$5::jsonb,$6 FROM messages m WHERE m.id = $1 AND NOT m.deleted
    ON CONFLICT (message_id) DO UPDATE SET body = EXCLUDED.body, confidence = EXCLUDED.confidence, note = EXCLUDED.note, sources = EXCLUDED.sources, provider = EXCLUDED.provider, dismissed = false, created_at = now()`,
    [last.id, s.body, s.confidence, s.note, JSON.stringify(s.sources), s.provider]);
  return true;
}

export const maxLength = (platform: string, kind: string) => (kind === 'dm' ? (platform === 'instagram' ? 1000 : 2000) : platform === 'instagram' ? 2200 : 8000);

/** Pošiljanje: rezerviraj v bazi, pošlji enkrat, zapiši izid. */
export async function send(ctx: Ctx, user: { id: string; name: string }, conversationId: string, text: string, requestId: string): Promise<SendResult['kind']> {
  const body = text.trim();
  if (!body) throw new AppError(400, 'Napišite odgovor.');
  const job = await ctx.db.tx(async (q) => {
    const c = (await q.query(`SELECT c.*, n.page_id, n.page_token_enc FROM conversations c JOIN connections n ON n.id = c.connection_id WHERE c.id = $1 FOR UPDATE OF c`, [conversationId])).rows[0];
    if (!c) throw notFound('Pogovor');
    const repeat = (await q.query('SELECT state FROM messages WHERE request_id = $1', [requestId])).rows[0];
    if (repeat) return { repeat: repeat.state as string };
    if (body.length > maxLength(c.platform, c.kind)) throw new AppError(400, `Odgovor je predolg (največ ${maxLength(c.platform, c.kind)} znakov).`);
    // Prekinjeno pošiljanje postane neznano; samo človek sme odločiti, kaj sledi.
    await q.query(`UPDATE messages SET state = 'unknown' WHERE conversation_id = $1 AND state = 'sending' AND created_at < $2`, [c.id, new Date(Date.now() - 120_000)]);
    const pending = (await q.query(`SELECT state FROM messages WHERE conversation_id = $1 AND state IN ('sending','unknown') LIMIT 1`, [c.id])).rows[0];
    if (pending) throw new AppError(409, pending.state === 'sending' ? 'Odgovor se že pošilja.' : 'Za prejšnji odgovor ne vemo, ali je bil poslan. Najprej ga preverite.');
    const last = (await q.query(`SELECT id, external_id, created_at FROM messages WHERE conversation_id = $1 AND direction = 'in' AND NOT deleted ORDER BY created_at DESC LIMIT 1`, [c.id])).rows[0];
    if (!last) throw new AppError(409, 'V pogovoru ni sporočila, na katero bi lahko odgovorili.');
    if (c.kind === 'dm' && Date.now() - new Date(last.created_at).getTime() > DAY) throw new AppError(409, 'Minilo je več kot 24 ur od zadnjega sporočila osebe, zato Meta odgovora ne dovoli.');
    const id = (await q.query(`INSERT INTO messages (conversation_id, direction, body, state, request_id, reply_to, sent_by, created_at) VALUES ($1,'out',$2,'sending',$3,$4,$5,$6) RETURNING id`,
      [c.id, body, requestId, last.id, user.id, new Date()])).rows[0]!.id;
    // Instagram dovoli odgovor samo na komentar prve ravni.
    const target = c.kind === 'dm' ? c.thread_key : c.platform === 'instagram' ? c.thread_key : last.external_id;
    return { id, c, target, lastId: last.id };
  });
  if ('repeat' in job) return job.repeat === 'sent' ? 'sent' : job.repeat === 'failed' ? 'failed' : 'unknown';

  const res = await ctx.meta.send({ platform: job.c.platform, kind: job.c.kind, pageId: job.c.page_id, target: job.target, text: body, token: decrypt(job.c.page_token_enc, ctx.cfg.encryptionKey) })
    .catch((): SendResult => ({ kind: 'unknown' }));
  return ctx.db.tx(async (q) => {
    // Webhook z lastnim odgovorom je lahko prehitel ta zapis; potrjenega stanja ne poslabšamo.
    const final = (await q.query(`UPDATE messages SET state = CASE WHEN state = 'sent' THEN 'sent' ELSE $2 END, external_id = COALESCE(external_id, $3), error = $4 WHERE id = $1 RETURNING state`,
      [job.id, res.kind, res.kind === 'sent' ? res.id : null, res.kind === 'failed' ? res.reason : null])).rows[0]?.state as SendResult['kind'] | undefined ?? res.kind;
    if (final === 'sent') {
      const newer = (await q.query(`SELECT 1 FROM messages WHERE conversation_id = $1 AND direction = 'in' AND NOT deleted AND created_at > (SELECT created_at FROM messages WHERE id = $2) LIMIT 1`, [job.c.id, job.lastId])).rows.length;
      await q.query(`UPDATE conversations SET status = $2, last_message_at = now() WHERE id = $1`, [job.c.id, newer ? 'waiting' : 'answered']);
    }
    const where = job.c.kind === 'dm' ? 'zasebno sporočilo' : 'komentar';
    await audit(q, user.name, 'Sporočila', final === 'sent' ? `Poslan odgovor na ${where}` : final === 'failed' ? `Odgovor na ${where} ni bil poslan` : `Izid odgovora na ${where} ni znan`);
    return final;
  });
}

/** Zaposleni je na omrežju preveril, ali je bil odgovor objavljen. */
export async function resolveUnknown(ctx: Ctx, user: { name: string }, messageId: string, wasSent: boolean): Promise<void> {
  await ctx.db.tx(async (q) => {
    const m = (await q.query(`UPDATE messages SET state = $2, error = $3 WHERE id = $1 AND state = 'unknown' RETURNING conversation_id`, [messageId, wasSent ? 'sent' : 'failed', wasSent ? null : 'Preverjeno: ni bilo poslano.'])).rows[0];
    if (!m) throw notFound('Sporočilo');
    if (wasSent) await q.query(`UPDATE conversations SET status = 'answered' WHERE id = $1`, [m.conversation_id]);
    await audit(q, user.name, 'Sporočila', wasSent ? 'Potrjeno, da je bil odgovor poslan' : 'Potrjeno, da odgovor ni bil poslan');
  });
}

import type { Db } from '../db/db.js';
import { audit } from './audit.js';
import type { Config } from './config.js';
import { notFound } from './errors.js';

/** Obljuba s strani o zasebnosti: sporočila največ 12 mesecev, imena in slike največ 30 dni po zadnji uporabi. */
export async function runRetention(db: Db, cfg: Pick<Config, 'RETENTION_MONTHS' | 'PROFILE_RETENTION_DAYS'>, now = new Date()): Promise<{ messages: number; profiles: number }> {
  return db.tx(async (q) => {
    const cut = new Date(now); cut.setMonth(cut.getMonth() - cfg.RETENTION_MONTHS);
    const profileCut = new Date(now.getTime() - cfg.PROFILE_RETENTION_DAYS * 86_400_000);
    const messages = (await q.query('DELETE FROM messages WHERE created_at < $1 RETURNING id', [cut])).rows.length;
    await q.query('DELETE FROM conversations c WHERE NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id)');
    await q.query('DELETE FROM contacts c WHERE last_seen_at < $1 AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id = c.id)', [profileCut]);
    const profiles = (await q.query(`UPDATE contacts SET name = NULL, username = NULL, avatar_url = NULL WHERE last_seen_at < $1 AND (name IS NOT NULL OR username IS NOT NULL OR avatar_url IS NOT NULL) RETURNING id`, [profileCut])).rows.length;
    await q.query('DELETE FROM seen_events WHERE seen_at < $1', [profileCut]);
    await q.query('DELETE FROM sessions WHERE expires_at < $1', [now]);
    await q.query('DELETE FROM oauth_states WHERE expires_at < $1', [now]);
    await q.query('DELETE FROM mentions WHERE published_at < $1', [cut]);
    await q.query('DELETE FROM audit_log WHERE at < $1', [cut]);
    await q.query(`INSERT INTO job_runs (name, last_run, detail) VALUES ('retention',$1,$2) ON CONFLICT (name) DO UPDATE SET last_run = EXCLUDED.last_run, detail = EXCLUDED.detail`, [now, `${messages} sporočil, ${profiles} profilov`]);
    return { messages, profiles };
  });
}

/** Zahteva za izbris: vsa sporočila osebe, odgovori nanje in profil. */
export async function erasePerson(db: Db, actor: string, contactId: string): Promise<void> {
  await db.tx(async (q) => {
    const c = (await q.query('SELECT id FROM contacts WHERE id = $1 FOR UPDATE', [contactId])).rows[0];
    if (!c) throw notFound('Oseba');
    // Zasebni pogovor pripada samo tej osebi; izbriše se v celoti, tudi odgovori, poslani mimo bota.
    await q.query(`DELETE FROM conversations v USING contacts t WHERE t.id = $1 AND v.connection_id = t.connection_id AND v.platform = t.platform AND v.kind = 'dm' AND v.thread_key = t.external_id`, [contactId]);
    const touched = (await q.query('SELECT DISTINCT conversation_id AS id FROM messages WHERE contact_id = $1', [contactId])).rows.map((r) => r.id);
    await q.query(`DELETE FROM messages WHERE reply_to IN (SELECT id FROM messages WHERE contact_id = $1)`, [contactId]);
    await q.query('DELETE FROM contacts WHERE id = $1', [contactId]);
    // Nit komentarjev, v kateri ni ostal noben drug človek, nima več namena.
    for (const id of touched) await q.query(`DELETE FROM conversations v WHERE v.id = $1 AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = v.id AND m.direction = 'in')`, [id]);
    await audit(q, actor, 'Zasebnost', 'Izbrisani podatki osebe na zahtevo');
  });
}

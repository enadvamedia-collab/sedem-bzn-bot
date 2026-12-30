import type { Ctx } from './inbox.js';
import { enrich, ingest } from './inbox.js';
import { decrypt } from './crypto.js';

/**
 * Prebere komentarje neposredno s strani. Dopolnjuje webhook, ki ga Meta za komentarje pošilja šele objavljeni aplikaciji.
 * Okno mora biti krajše od hrambe ključev v seen_events (30 dni), sicer bi se izbrisani podatki osebe vrnili.
 */
const WINDOW_DAYS = 14;
let running: Promise<{ added: number; errors: string[] }> | null = null;
export function syncComments(ctx: Ctx) { return (running ??= run(ctx).finally(() => { running = null; })); }

async function run(ctx: Ctx): Promise<{ added: number; errors: string[] }> {
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000), errors: string[] = []; let added = 0;
  for (const c of (await ctx.db.query('SELECT * FROM connections')).rows) {
    const token = decrypt(c.page_token_enc, ctx.cfg.encryptionKey);
    for (const platform of ['facebook', 'instagram'] as const) {
      const accountId = platform === 'facebook' ? c.page_id : c.ig_id;
      if (!accountId) continue;
      try {
        for (const p of await ctx.meta.comments({ platform, accountId, username: c.ig_username, token, since })) {
          const id = await ingest(ctx, p.event);
          if (!id) continue;
          added++;
          await ctx.db.query('UPDATE conversations SET post_text = $2, post_url = $3 WHERE id = (SELECT conversation_id FROM messages WHERE id = $1) AND post_text IS NULL', [id, (p.postText ?? '').slice(0, 500), p.postUrl]);
          await enrich(ctx, id).catch(() => undefined);
        }
      } catch (e) { errors.push(`${platform === 'facebook' ? 'Facebook' : 'Instagram'}: ${(e as Error).message}`); ctx.log('branje komentarjev ni uspelo', { platform, error: (e as Error).message.slice(0, 120) }); }
    }
  }
  return { added, errors };
}

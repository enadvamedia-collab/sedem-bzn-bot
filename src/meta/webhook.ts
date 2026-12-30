import { z } from 'zod';
import { sha256 } from '../core/crypto.js';

/** Metini dogodki, prevedeni v enotno obliko. Nepoznane oblike se preštejejo in prezrejo. */
export interface InboundEvent {
  platform: 'facebook' | 'instagram';
  accountId: string;
  kind: 'comment' | 'dm';
  action: 'new' | 'edit' | 'delete';
  externalId: string;
  parentId: string | null;
  postId: string | null;
  senderId: string | null;
  /** Prejemnik; potreben pri lastnih sporočilih (echo). */
  recipientId: string | null;
  senderName: string | null;
  senderUsername: string | null;
  text: string | null;
  hasAttachment: boolean;
  own: boolean;
  at: Date;
  dedupeKey: string;
}

/** Webhook in branje s strani dasta isti ključ, zato se komentar nikoli ne shrani dvakrat. */
export const dedupeKeyOf = (e: Omit<InboundEvent, 'dedupeKey'>) =>
  sha256([e.platform, e.accountId, e.kind, e.action, e.externalId, e.action === 'edit' ? sha256(e.text ?? '') : ''].join('|'));

const id = z.union([z.string().min(1).max(256), z.number().int().nonnegative()]).transform(String);
const from = z.object({ id, name: z.string().optional(), username: z.string().optional() }).optional();
const FbComment = z.object({
  item: z.literal('comment'),
  verb: z.enum(['add', 'edit', 'edited', 'remove', 'delete']),
  comment_id: id, post_id: id.optional(), parent_id: id.optional(), message: z.string().optional(),
  from, photo: z.string().optional(), video: z.string().optional(), created_time: z.union([z.number(), z.string()]).optional()
});
const IgComment = z.object({ id: id.optional(), comment_id: id.optional(), text: z.string().optional(), from, media: z.object({ id }).optional(), parent_id: id.optional() });
const Messaging = z.object({
  sender: z.object({ id }), recipient: z.object({ id }), timestamp: z.union([z.number(), z.string()]).optional(),
  message: z.object({ mid: id, text: z.string().optional(), is_deleted: z.boolean().optional(), is_echo: z.boolean().optional(), attachments: z.array(z.unknown()).optional() })
});
const Envelope = z.object({ object: z.enum(['page', 'instagram']), entry: z.array(z.unknown()).max(5000) });
const Entry = z.object({
  id, time: z.union([z.number(), z.string()]).optional(),
  changes: z.array(z.unknown()).optional(), messaging: z.array(z.unknown()).optional()
});
const Change = z.object({ field: z.string(), value: z.unknown() });

function toDate(v: string | number | undefined): Date {
  const n = Number(v);
  const d = v === undefined ? new Date() : Number.isFinite(n) ? new Date(n > 1e12 ? n : n * 1000) : new Date(v);
  // Čas iz prihodnosti ali neveljaven čas bi pokvaril vrstni red in rok hrambe.
  return Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 300_000 ? new Date() : d;
}
const clean = (s: string | undefined) => s?.replace(/[\p{C}]/gu, '').trim().slice(0, 120) || null;

export function parseWebhook(payload: unknown): { events: InboundEvent[]; ignored: number } {
  const env = Envelope.safeParse(payload);
  if (!env.success) return { events: [], ignored: 1 };
  const platform = env.data.object === 'page' ? 'facebook' : 'instagram';
  const events: InboundEvent[] = [];
  let ignored = 0;
  const add = (e: Omit<InboundEvent, 'dedupeKey' | 'platform'>) =>
    events.push({ ...e, platform, dedupeKey: dedupeKeyOf({ ...e, platform }) });

  for (const raw of env.data.entry) {
    const entry = Entry.safeParse(raw);
    if (!entry.success) { ignored++; continue; }
    const accountId = entry.data.id;
    for (const m of entry.data.messaging ?? []) {
      const p = Messaging.safeParse(m);
      if (!p.success) { ignored++; continue; } // odzivi, potrdila o branju ...
      const { message: msg, sender, recipient, timestamp } = p.data;
      add({
        accountId, kind: 'dm', action: msg.is_deleted ? 'delete' : 'new', externalId: msg.mid, parentId: null, postId: null,
        senderId: sender.id, recipientId: recipient.id, senderName: null, senderUsername: null,
        text: msg.text ?? null, hasAttachment: !!msg.attachments?.length, own: msg.is_echo === true || sender.id === accountId, at: toDate(timestamp ?? entry.data.time)
      });
    }
    for (const c of entry.data.changes ?? []) {
      const ch = Change.safeParse(c);
      if (!ch.success) { ignored++; continue; }
      if (platform === 'facebook' && ch.data.field === 'feed') {
        const p = FbComment.safeParse(ch.data.value);
        if (!p.success) { ignored++; continue; }
        const v = p.data;
        add({
          accountId, kind: 'comment', action: v.verb === 'add' ? 'new' : v.verb.startsWith('edit') ? 'edit' : 'delete', externalId: v.comment_id,
          // Pri komentarju prve ravni je parent_id enak objavi.
          parentId: v.parent_id && v.post_id && v.parent_id !== v.post_id ? v.parent_id : null, postId: v.post_id ?? null,
          senderId: v.from?.id ?? null, recipientId: null, senderName: clean(v.from?.name), senderUsername: null,
          text: v.message ?? null, hasAttachment: !!(v.photo || v.video), own: v.from?.id === accountId, at: toDate(v.created_time ?? entry.data.time)
        });
      } else if (platform === 'instagram' && ch.data.field === 'comments') {
        const p = IgComment.safeParse(ch.data.value);
        const cid = p.success ? p.data.comment_id ?? p.data.id : undefined;
        if (!p.success || !cid) { ignored++; continue; }
        const v = p.data;
        add({
          accountId, kind: 'comment', action: 'new', externalId: cid, parentId: v.parent_id ?? null, postId: v.media?.id ?? null,
          senderId: v.from?.id ?? null, recipientId: null, senderName: null, senderUsername: clean(v.from?.username),
          text: v.text ?? null, hasAttachment: false, own: v.from?.id === accountId, at: toDate(entry.data.time)
        });
      } else ignored++;
    }
  }
  return { events, ignored };
}

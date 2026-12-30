import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { z } from 'zod';

/** Samo dovoljenja, ki jih koda res uporablja. Instagram in portfelj izbere lastnik ob povezavi. */
export const SCOPES = {
  page: ['pages_show_list', 'pages_manage_metadata', 'pages_read_engagement', 'pages_messaging', 'pages_read_user_content', 'pages_manage_engagement', 'pages_manage_posts', 'read_insights'],
  instagram: ['instagram_basic', 'instagram_manage_comments', 'instagram_manage_messages', 'instagram_content_publish', 'instagram_manage_insights'],
  portfolio: ['business_management'],
  ads: ['ads_read', 'ads_management', 'pages_show_list', 'pages_read_engagement', 'business_management']
} as const;

const opt = z.string().trim().transform((v) => v || undefined).optional();
const Env = z.object({
  APP_MODE: z.enum(['demo', 'live']).default('demo'),
  PORT: z.coerce.number().int().default(3200),
  HOST: z.string().default('127.0.0.1'),
  APP_BASE_URL: z.string().url().default('http://127.0.0.1:3200').transform((u) => u.replace(/\/+$/, '')),
  BRAND_NAME: z.string().min(1).max(40).default('Sedem Bot'),
  DATABASE_URL: opt,
  APP_ENCRYPTION_KEY: opt,
  META_APP_ID: opt,
  META_APP_SECRET: opt,
  META_WEBHOOK_VERIFY_TOKEN: opt,
  META_GRAPH_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v26.0'),
  AI_PROVIDER: z.enum(['local', 'anthropic']).default('local'),
  ANTHROPIC_API_KEY: opt,
  AI_MODEL: z.string().default('claude-sonnet-5-6'),
  RETENTION_MONTHS: z.coerce.number().int().min(1).max(12).default(12),
  /** Največji skupni proračun enega oglasa, v valuti računa. Varovalka pred tipkarsko napako. */
  AD_MAX_BUDGET: z.coerce.number().int().min(1).max(100_000).default(500),
  PROFILE_RETENTION_DAYS: z.coerce.number().int().min(1).max(30).default(30)
});
export type Config = z.infer<typeof Env> & { metaAppSecret: string; verifyToken: string; encryptionKey: Buffer };

const DEMO_KEY = Buffer.alloc(32, 7);

/** V načinu live manjkajoča nastavitev ustavi zagon; v demu so vrednosti namenoma lažne. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const c = Env.parse(env);
  if (c.APP_MODE === 'live') {
    const missing = (['DATABASE_URL', 'APP_ENCRYPTION_KEY', 'META_APP_ID', 'META_APP_SECRET', 'META_WEBHOOK_VERIFY_TOKEN'] as const).filter((k) => !c[k]);
    if (missing.length) throw new Error(`Manjkajo nastavitve: ${missing.join(', ')}`);
    if (!c.APP_BASE_URL.startsWith('https://')) throw new Error('APP_BASE_URL mora biti https v načinu live');
  }
  if (c.AI_PROVIDER === 'anthropic' && !c.ANTHROPIC_API_KEY) throw new Error('Manjka ANTHROPIC_API_KEY');
  const key = c.APP_MODE === 'live' ? Buffer.from(c.APP_ENCRYPTION_KEY!, 'base64') : DEMO_KEY;
  if (key.length !== 32) throw new Error('APP_ENCRYPTION_KEY mora biti 32 bajtov v base64');
  return { ...c, encryptionKey: key, metaAppSecret: c.META_APP_SECRET ?? 'demo-app-secret', verifyToken: c.META_WEBHOOK_VERIFY_TOKEN ?? 'demo-verify-token' };
}

/** Na strežniku velja .env: gostovanje lahko podeduje spremenljivke druge aplikacije na istem računu. */
export function loadDotEnv(override = false, file = '.env'): void {
  if (!existsSync(file)) return;
  for (const [k, v] of Object.entries(parseEnv(readFileSync(file, 'utf8').replace(/\r/g, '')))) if (override || process.env[k] === undefined) process.env[k] = v;
}

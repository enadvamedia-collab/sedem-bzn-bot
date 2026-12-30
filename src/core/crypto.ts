import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { AppError } from './errors.js';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const randomToken = (n = 32) => randomBytes(n).toString('base64url');
export const hmacHex = (s: string, key: string) => createHmac('sha256', key).update(s).digest('hex');

export function encrypt(plain: string, key: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(enc: string, key: Buffer): string {
  const b = Buffer.from(enc, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

const scrypt = promisify(scryptCb) as (p: string, s: Buffer, l: number, o: object) => Promise<Buffer>;
const S = { N: 16384, r: 8, p: 1 };
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 12) throw new AppError(400, 'Geslo mora imeti vsaj 12 znakov.');
  const salt = randomBytes(16);
  return `scrypt$${S.N}$${S.r}$${S.p}$${salt.toString('base64')}$${(await scrypt(password, salt, 32, S)).toString('base64')}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const want = Buffer.from(key, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), want.length, { N: +n!, r: +r!, p: +p! });
  return timingSafeEqual(got, want);
}
/** Enako trajanje prijave, tudi če uporabnik ne obstaja. */
export const DUMMY_HASH = `scrypt$16384$8$1$${'A'.repeat(22)}==$${'A'.repeat(43)}=`;

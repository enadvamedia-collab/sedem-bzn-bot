import type { Q } from '../db/db.js';
export type Area = 'Sporočila' | 'Objave' | 'Oglasi' | 'Omembe' | 'Znanje' | 'Nastavitve' | 'Zasebnost' | 'Prijava';
/** Nikoli ne vpisuj besedila sporočil ali imen strank. */
export const audit = (q: Q, actor: string, area: Area, action: string) =>
  q.query('INSERT INTO audit_log (actor, area, action) VALUES ($1,$2,$3)', [actor, area, action]);

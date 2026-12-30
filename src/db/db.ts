import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

type Row = Record<string, any>;
export interface Q { query<T extends Row = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[]; count: number }> }
export interface Db extends Q {
  tx<T>(fn: (q: Q) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export async function connectPg(url: string): Promise<Db> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  pool.on('error', () => undefined); // prekinjena mirujoča povezava ne sme ustaviti procesa
  const wrap = (c: { query: (s: string, p?: unknown[]) => Promise<any> }): Q => ({
    async query(sql, params) { const r = await c.query(sql, params); return { rows: r.rows, count: r.rowCount ?? 0 }; }
  });
  return {
    ...wrap(pool as any),
    async tx(fn) {
      const c = await pool.connect();
      try { await c.query('BEGIN'); const out = await fn(wrap(c as any)); await c.query('COMMIT'); return out; }
      catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
      finally { c.release(); }
    },
    async exec(sql) { await pool.query(sql); },
    close: () => pool.end()
  };
}

/** Vgrajen PostgreSQL za razvoj in teste; brez namestitve. */
export async function connectLocal(dir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dir);
  const wrap = (c: any): Q => ({ async query(sql, params) { const r = await c.query(sql, params); return { rows: r.rows, count: r.affectedRows || r.rows.length }; } });
  return { ...wrap(db), tx: (fn) => db.transaction((t) => fn(wrap(t))) as any, async exec(sql) { await db.exec(sql); }, close: () => db.close() };
}

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../db/migrations');
export async function migrate(db: Db): Promise<string[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS migrations (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query<{ name: string }>('SELECT name FROM migrations')).rows.map((r) => r.name));
  const ran: string[] = [];
  for (const f of readdirSync(DIR).filter((x) => x.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    await db.exec(`BEGIN;\n${readFileSync(path.join(DIR, f), 'utf8')}\nINSERT INTO migrations (name) VALUES ('${f}');\nCOMMIT;`);
    ran.push(f);
  }
  return ran;
}

import { readFile } from 'node:fs/promises';
import pg from 'pg';
import type { Telemetry } from './telemetry.ts';

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  /** Menjalankan beberapa pernyataan SQL sekaligus, untuk skema. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export const readSchema = () => readFile(new URL('./schema.sql', import.meta.url), 'utf8');

export function openServer(url: string, maxConnections = 10): Db {
  const pool = new pg.Pool({ connectionString: url, max: maxConnections, idleTimeoutMillis: 5_000 });
  pool.on('error', (err) => console.error('Koneksi PostgreSQL terputus:', err.message));
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn({
          query: async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[],
        });
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => { await pool.query(sql); },
    close: () => pool.end(),
  };
}

/** Database yang sama, dengan nama tiap kuerinya tercatat di jejak permintaan. */
export function traced(db: Db, telemetry: Telemetry): Db {
  const wrap = (q: Queryable): Queryable => ({ query: (sql, params) => telemetry.query(sql, () => q.query(sql, params)) });
  return { ...wrap(db), tx: (fn) => db.tx((q) => fn(wrap(q))), exec: (sql) => db.exec(sql), close: () => db.close() };
}

export function hasPgCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && err.code === code;
}

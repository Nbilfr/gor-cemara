import { mkdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { readSchema, type Db } from './db.ts';

/** PostgreSQL di dalam proses Node, skemanya langsung siap. Tanpa dataDir, database hidup di memori (dipakai tes). */
export async function openEmbedded(dataDir?: string): Promise<Db> {
  if (dataDir) await mkdir(dataDir, { recursive: true });
  const lite = await PGlite.create({ dataDir, extensions: { btree_gist } });
  await lite.exec(await readSchema());
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await lite.query<T>(sql, params)).rows,
    tx: (fn) =>
      lite.transaction((t) =>
        fn({ query: async <T>(sql: string, params: unknown[] = []) => (await t.query<T>(sql, params)).rows }),
      ),
    exec: async (sql) => { await lite.exec(sql); },
    close: () => lite.close(),
  };
}

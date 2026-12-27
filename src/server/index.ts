import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { removeFabricatedData } from './cleanup.ts';
import { openServer, readSchema, type Db } from './db.ts';
import { Midtrans, midtransFromEnv } from './midtrans.ts';
import { seedCourts, seedStaff } from './seed.ts';
import { createTelemetry } from './telemetry.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const production = process.env.NODE_ENV === 'production';
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);
else if (!production) process.loadEnvFile(`${root}.env.example`);

const { STAFF_USERNAME, STAFF_PASSWORD, DATABASE_URL } = process.env;
if (!STAFF_USERNAME || !STAFF_PASSWORD) throw new Error('STAFF_USERNAME dan STAFF_PASSWORD wajib diisi.');

async function openDatabase(): Promise<Db> {
  if (!DATABASE_URL) return (await import('./embedded.ts')).openEmbedded(`${root}data/pg`);
  const server = openServer(DATABASE_URL);
  await server.exec(await readSchema());
  return server;
}

const midtrans = midtransFromEnv(process.env);
const db = await openDatabase();
await seedCourts(db);
await removeFabricatedData(db);
await seedStaff(db, STAFF_USERNAME, STAFF_PASSWORD);

// Di hosting ada satu proxy di depan aplikasi; tanpa ini batas percobaan berlaku untuk semua orang sekaligus.
const telemetry = createTelemetry({ service: 'gor-cemara' });
const app = await buildApp({ db, telemetry, gateway: midtrans && new Midtrans(midtrans), secureCookie: production, logger: true, behindProxy: production });
app.addHook('onClose', async () => { await telemetry.flush(); await db.close(); });
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => void app.close().then(() => process.exit(0)));

await app.listen({ port: Number(process.env.PORT ?? 4000), host: production ? '0.0.0.0' : '127.0.0.1' });

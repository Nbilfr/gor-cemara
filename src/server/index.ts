import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { venueTime } from './clock.ts';
import { openEmbedded, openServer } from './db.ts';
import { seedCatalog, seedDemoBookings, seedDemoHistory, seedStaff } from './seed.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const production = process.env.NODE_ENV === 'production';
if (existsSync(`${root}.env`)) process.loadEnvFile(`${root}.env`);
else if (!production) process.loadEnvFile(`${root}.env.example`);

const { STAFF_USERNAME, STAFF_PASSWORD, DATABASE_URL, DEMO_DATA } = process.env;
if (!STAFF_USERNAME || !STAFF_PASSWORD) throw new Error('STAFF_USERNAME dan STAFF_PASSWORD wajib diisi.');

const db = DATABASE_URL ? await openServer(DATABASE_URL) : await openEmbedded(`${root}data/pg`);
await seedCatalog(db);
await seedStaff(db, STAFF_USERNAME, STAFF_PASSWORD);
if (DEMO_DATA === '1') {
  const { today } = venueTime(new Date());
  await seedDemoBookings(db, today);
  await seedDemoHistory(db, today);
}

// Di hosting ada satu proxy di depan aplikasi; tanpa ini batas percobaan berlaku untuk semua orang sekaligus.
const app = await buildApp({ db, secureCookie: production, logger: true, behindProxy: production });
app.addHook('onClose', () => db.close());
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => void app.close().then(() => process.exit(0)));

await app.listen({ port: Number(process.env.PORT ?? 4000), host: production ? '0.0.0.0' : '127.0.0.1' });

import { openServer, readSchema } from './db.ts';
import { seedCatalog, seedStaff } from './seed.ts';

// Dijalankan saat build, supaya fungsi serverless tidak perlu menyiapkan skema setiap kali bangun.
const { DATABASE_URL, STAFF_USERNAME, STAFF_PASSWORD } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi. Hubungkan database ke proyek ini dulu.');
if (!STAFF_USERNAME || !STAFF_PASSWORD) throw new Error('STAFF_USERNAME dan STAFF_PASSWORD wajib diisi.');

const db = openServer(DATABASE_URL, 1);
try {
  await db.exec(await readSchema());
  await seedCatalog(db);
  await seedStaff(db, STAFF_USERNAME, STAFF_PASSWORD);
  console.log('Skema dan akun kasir siap.');
} finally {
  await db.close();
}

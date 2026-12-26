import { openServer, readSchema } from './db.ts';
import { seedCatalog, seedStaff } from './seed.ts';

// Dijalankan saat build, supaya fungsi serverless tidak perlu menyiapkan skema setiap kali bangun.
const { DATABASE_URL, STAFF_USERNAME, STAFF_PASSWORD } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi. Hubungkan database ke proyek ini dulu.');

const db = openServer(DATABASE_URL, 1);
try {
  await db.exec(await readSchema());
  await seedCatalog(db);
  if (STAFF_USERNAME && STAFF_PASSWORD) {
    await seedStaff(db, STAFF_USERNAME, STAFF_PASSWORD);
    console.log('Skema dan akun kasir siap.');
  } else {
    // Tanpa akun, tidak ada yang bisa masuk ke halaman staf. Halaman pemesanan tetap jalan.
    console.warn('Skema siap. Akun kasir belum dibuat karena STAFF_USERNAME atau STAFF_PASSWORD kosong.');
  }
} finally {
  await db.close();
}

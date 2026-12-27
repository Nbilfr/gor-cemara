import { removeFabricatedData } from './cleanup.ts';
import { openServer, readSchema } from './db.ts';
import { midtransFromEnv } from './midtrans.ts';
import { seedCourts, seedStaff } from './seed.ts';

// Dijalankan saat build, supaya fungsi serverless tidak perlu menyiapkan skema setiap kali bangun.
const { DATABASE_URL, STAFF_USERNAME, STAFF_PASSWORD } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi. Hubungkan database ke proyek ini dulu.');

midtransFromEnv(process.env); // kunci yang diisi setengah menggagalkan build, bukan pembayaran pertama
const db = openServer(DATABASE_URL, 1);
try {
  await db.exec(await readSchema());
  await seedCourts(db);
  const removed = await removeFabricatedData(db);
  if (removed) console.log(`${removed} booking karangan dari versi lama dihapus.`);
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

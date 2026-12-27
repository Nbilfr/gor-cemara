import type { Db } from './db.ts';

/**
 * Versi lama mengisi database dengan booking, penjualan, dan barang karangan. Baris itu dibuang di sini.
 * Kode booking asli selalu enam karakter dan tidak pernah memuat angka 0 atau 1 (lihat CODE_ALPHABET), jadi
 * kode karangan bisa dikenali dengan pasti: SIM + angka, atau D + tanggal + nomor urut. Nomor HP-nya juga seragam.
 */
export async function removeFabricatedData(db: Db): Promise<number> {
  return db.tx(async (q) => {
    const fake = `select id from bookings where phone ~ '^08120000000[0-8]$'
      and (code ~ '^SIM([0-9]{5}|[0-9]{8})$' or code ~ '^D[0-9]{7}$' or (code ~ '^D[0-9]{5}$' and code ~ '[01]'))`;
    await q.query(`delete from sale_items where sale_id in (select id from sales where booking_id in (${fake}))`);
    await q.query(`delete from sales where booking_id in (${fake})`);
    const gone = await q.query(`delete from bookings where id in (${fake}) returning id`);
    await q.query(`delete from products p where not exists (select 1 from sale_items i where i.product_id = p.id) and (p.id, p.name, p.price, p.stock) in (
      (1,'Kok satuan',12000,60),(2,'Kok 1 slop',125000,14),(3,'Sewa raket',20000,8),(4,'Grip karet',15000,25),
      (5,'Air mineral',5000,96),(6,'Isotonik',9000,48),(7,'Kopi sachet',6000,40),(8,'Handuk kecil',25000,3))`);
    // Versi lama yang masih hidup selama pergantian akan mencoba mengisi ulang; database menolaknya.
    await q.query('alter table bookings drop constraint if exists bookings_code_format');
    await q.query(`alter table bookings add constraint bookings_code_format check (code ~ '^[A-HJKMNP-Z2-9]{6}$') not valid`);
    return gone.length;
  });
}

import { randomUUID } from 'node:crypto';
import { addDays, bookingTotal, CLOSE_HOUR, EVENING_HOUR, isWeekend, OPEN_HOUR } from '../shared/domain.ts';
import { hashPassword } from './auth.ts';
import type { Db } from './db.ts';

export async function seedCatalog(db: Db): Promise<void> {
  await db.query(`insert into courts (id, name) values (1,'Lapangan 1'),(2,'Lapangan 2'),(3,'Lapangan 3'),(4,'Lapangan 4')
    on conflict do nothing`);
  await db.query(`insert into products (id, name, price, stock) values
    (1,'Kok satuan',12000,60),(2,'Kok 1 slop',125000,14),(3,'Sewa raket',20000,8),(4,'Grip karet',15000,25),
    (5,'Air mineral',5000,96),(6,'Isotonik',9000,48),(7,'Kopi sachet',6000,40),(8,'Handuk kecil',25000,3)
    on conflict do nothing`);
}

export async function seedStaff(db: Db, username: string, password: string): Promise<void> {
  await db.query(
    `insert into staff (username, password_hash) values ($1, $2)
     on conflict (username) do update set password_hash = excluded.password_hash`,
    [username, await hashPassword(password)]);
}

/** Booking contoh supaya demo tidak kosong. Nama dan nomornya fiktif. */
export async function seedDemoBookings(db: Db, today: string): Promise<void> {
  const pattern: [number, number, number, string][] = [
    [1, 7, 9, 'Bu Ratna'], [2, 8, 9, 'Dimas'], [4, 9, 11, 'SD Cemara'], [3, 13, 15, 'Yoga'], [1, 16, 18, 'Klub Rabu'],
    [2, 18, 20, 'Kantor Pos'], [3, 19, 22, 'PB Tunas'], [1, 19, 21, 'Sinta'], [4, 20, 22, 'Hendra'],
  ];
  for (let day = 0; day < 4; day++) {
    const date = addDays(today, day);
    for (const [i, [court, start, end, name]] of pattern.entries()) {
      if ((i + day) % (day + 2) === 1) continue;
      await db.query(
        `insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total)
         values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing`,
        [`D${date.slice(5).replace('-', '')}${i}`, court, date, start, end, name, `08120000000${i}`,
          bookingTotal(date, start, end)]);
    }
  }
}

/** Riwayat simulasi 8 minggu untuk mengisi laporan demo. Polanya tetap karena bilangan acaknya berbenih. */
export async function seedDemoHistory(db: Db, today: string): Promise<void> {
  const [existing] = await db.query(`select 1 from bookings where code like 'SIM%' limit 1`);
  if (existing) return;
  let state = 20_261;
  const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  const goods = await db.query<{ id: number; price: number }>('select id, price from products order by id');
  let serial = 0;

  await db.tx(async (q) => {
    for (let ago = 56; ago >= 1; ago--) {
      const date = addDays(today, -ago);
      for (let court = 1; court <= 4; court++) {
        for (let hour = OPEN_HOUR; hour < CLOSE_HOUR; hour++) {
          const evening = hour >= EVENING_HOUR && hour < 22;
          const chance = (evening ? 0.5 : hour < 10 ? 0.2 : 0.09) + (isWeekend(date) ? 0.14 : 0);
          if (random() > chance) continue;
          const end = Math.min(CLOSE_HOUR, hour + (random() < 0.55 ? 2 : 1));
          const total = bookingTotal(date, hour, end);
          const [booking] = await q.query<{ id: number }>(
            `insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total, status)
             values ($1, $2, $3, $4, $5, 'Data simulasi', '081200000000', $6, 'paid') on conflict do nothing returning id`,
            [`SIM${String(++serial).padStart(5, '0')}`, court, date, hour, end, total]);
          if (!booking) continue;
          const item = random() < 0.6 ? goods[Math.floor(random() ** 1.6 * goods.length)] : undefined;
          const quantity = item && item.price < 20_000 ? 1 + Math.floor(random() * 4) : 1;
          const sum = total + (item ? item.price * quantity : 0);
          const [sale] = await q.query<{ id: number }>(
            `insert into sales (request_id, booking_id, method, total, received, sold_on)
             values ($1, $2, 'qris', $3, $3, $4) returning id`, [randomUUID(), booking.id, sum, date]);
          if (item)
            await q.query('insert into sale_items (sale_id, product_id, quantity, unit_price) values ($1, $2, $3, $4)',
              [sale!.id, item.id, quantity, item.price]);
          hour = end - 1;
        }
      }
    }
  });
}

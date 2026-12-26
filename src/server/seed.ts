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

interface DemoBooking {
  code: string; court: number; date: string; start: number; end: number; name: string; total: number;
}
interface DemoSale extends DemoBooking {
  request: string; sum: number; product: number | null; quantity: number | null; price: number | null;
}

const UPCOMING: [number, number, number, string][] = [
  [1, 7, 9, 'Bu Ratna'], [2, 8, 9, 'Dimas'], [4, 9, 11, 'SD Cemara'], [3, 13, 15, 'Yoga'], [1, 16, 18, 'Klub Rabu'],
  [2, 18, 20, 'Kantor Pos'], [3, 19, 22, 'PB Tunas'], [1, 19, 21, 'Sinta'], [4, 20, 22, 'Hendra'],
];
const HISTORY_DAYS = 56;

/** Data fiktif untuk demo: booking beberapa hari ke depan dan riwayat 8 minggu. Aman dijalankan tiap hari. */
export async function seedDemo(db: Db, today: string): Promise<void> {
  await seedUpcoming(db, today);
  await seedHistory(db, today);
}

async function seedUpcoming(db: Db, today: string): Promise<void> {
  const rows: DemoBooking[] = [];
  for (let day = 0; day < 4; day++) {
    const date = addDays(today, day);
    const offset = Number(date.slice(8));
    for (const [i, [court, start, end, name]] of UPCOMING.entries()) {
      if ((i + offset) % 4 === 1) continue;
      rows.push({ code: `D${date.slice(2).replaceAll('-', '')}${i}`, court, date, start, end, name, total: bookingTotal(date, start, end) });
    }
  }
  await db.query(
    `insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total)
     select code, court, date, start, "end", name, '081200000000', total
     from jsonb_to_recordset($1::text::jsonb)
       as x(code text, court int, date date, start int, "end" int, name text, total int)
     on conflict do nothing`, [JSON.stringify(rows)]);
}

async function seedHistory(db: Db, today: string): Promise<void> {
  const from = addDays(today, -HISTORY_DAYS);
  const done = new Set((await db.query<{ date: string }>(
    `select distinct play_date::text as date from bookings where code like 'SIM%' and play_date >= $1`, [from]))
    .map((r) => r.date));
  const goods = await db.query<{ id: number; price: number }>('select id, price from products order by id');
  const rows: DemoSale[] = [];
  for (let date = from; date < today; date = addDays(date, 1))
    if (!done.has(date)) rows.push(...simulateDay(date, goods));
  if (!rows.length) return;

  await db.query(
    `with src as (
       select * from jsonb_to_recordset($1::text::jsonb) as x(code text, court int, date date, start int, "end" int,
         name text, total int, request uuid, sum int, product int, quantity int, price int)
     ), booked as (
       insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total, status)
       select code, court, date, start, "end", name, '081200000000', total, 'paid' from src
       on conflict do nothing returning id, code
     ), sold as (
       insert into sales (request_id, booking_id, method, total, received, sold_on)
       select request, booked.id, 'qris', sum, sum, date from src join booked using (code) returning id, request_id
     )
     insert into sale_items (sale_id, product_id, quantity, unit_price)
     select sold.id, product, quantity, price from src join sold on sold.request_id = src.request
     where product is not null`, [JSON.stringify(rows)]);
}

function simulateDay(date: string, goods: { id: number; price: number }[]): DemoSale[] {
  // Benihnya tanggal, jadi hari yang sama selalu menghasilkan pola yang sama.
  let state = (Number(date.replaceAll('-', '')) * 7_919) % 2_147_483_647;
  const random = () => (state = (state * 48_271) % 2_147_483_647) / 2_147_483_647;
  const rows: DemoSale[] = [];
  for (let court = 1; court <= 4; court++) {
    for (let hour = OPEN_HOUR; hour < CLOSE_HOUR; hour++) {
      const evening = hour >= EVENING_HOUR && hour < 22;
      const chance = (evening ? 0.5 : hour < 10 ? 0.2 : 0.09) + (isWeekend(date) ? 0.14 : 0);
      if (random() > chance) continue;
      const end = Math.min(CLOSE_HOUR, hour + (random() < 0.55 ? 2 : 1));
      const total = bookingTotal(date, hour, end);
      const item = random() < 0.6 ? goods[Math.floor(random() ** 1.6 * goods.length)] : undefined;
      const quantity = item ? (item.price < 20_000 ? 1 + Math.floor(random() * 4) : 1) : 0;
      rows.push({
        code: `SIM${date.slice(2).replaceAll('-', '')}${String(rows.length).padStart(2, '0')}`,
        court, date, start: hour, end, name: 'Data simulasi', total, request: randomUUID(),
        sum: total + (item ? item.price * quantity : 0),
        product: item?.id ?? null, quantity: item ? quantity : null, price: item?.price ?? null,
      });
      hour = end - 1;
    }
  }
  return rows;
}

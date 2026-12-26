import type { DaySummary, PaymentMethod, Product, SaleReceipt } from '../shared/domain.ts';
import { venueTime } from './clock.ts';
import { hasPgCode, type Db, type Queryable } from './db.ts';
import { AppError } from './errors.ts';

export interface NewSale {
  requestId: string;
  bookingId?: number | undefined;
  items: { productId: number; quantity: number }[];
  method: PaymentMethod;
  received: number;
}

export const listProducts = (db: Db) =>
  db.query<Product>('select id, name, price, stock from products order by id');

async function findSale(q: Queryable, requestId: string): Promise<SaleReceipt | undefined> {
  const [sale] = await q.query<SaleReceipt>(
    `select id, total, received, received - total as change, method from sales where request_id = $1`, [requestId]);
  return sale;
}

/** requestId membuat permintaan aman diulang: klik ganda tidak menagih atau mengurangi stok dua kali. */
export async function createSale(db: Db, input: NewSale, now: Date): Promise<SaleReceipt> {
  try {
    return await db.tx(async (q) => {
      const existing = await findSale(q, input.requestId);
      if (existing) return existing;

      let total = 0;
      if (input.bookingId !== undefined) {
        const [booking] = await q.query<{ total: number }>(
          `update bookings set status = 'paid' where id = $1 and status = 'booked' returning total`,
          [input.bookingId]);
        if (!booking) throw new AppError(409, 'booking_not_payable', 'Booking ini sudah dibayar atau dibatalkan.');
        total += booking.total;
      }

      // Urutan kunci baris selalu sama supaya dua kasir tidak saling mengunci.
      const items = input.items.toSorted((a, b) => a.productId - b.productId);
      const priced: { productId: number; quantity: number; price: number }[] = [];
      for (const item of items) {
        const [product] = await q.query<{ price: number }>(
          'update products set stock = stock - $2 where id = $1 and stock >= $2 returning price',
          [item.productId, item.quantity]);
        if (!product) throw new AppError(409, 'out_of_stock', 'Stok barang tidak cukup. Periksa lagi jumlahnya.');
        priced.push({ ...item, price: product.price });
        total += product.price * item.quantity;
      }

      const received = input.method === 'qris' ? total : input.received;
      if (received < total) throw new AppError(422, 'cash_short', 'Uang yang diterima kurang dari total.');

      const [sale] = await q.query<{ id: number }>(
        `insert into sales (request_id, booking_id, method, total, received, sold_on)
         values ($1, $2, $3, $4, $5, $6) returning id`,
        [input.requestId, input.bookingId ?? null, input.method, total, received, venueTime(now).today]);
      for (const p of priced)
        await q.query(
          'insert into sale_items (sale_id, product_id, quantity, unit_price) values ($1, $2, $3, $4)',
          [sale!.id, p.productId, p.quantity, p.price]);
      return { id: sale!.id, total, received, change: received - total, method: input.method };
    });
  } catch (err) {
    // Permintaan kembar yang berjalan bersamaan: yang kalah mengembalikan hasil pemenangnya.
    const lostRace = hasPgCode(err, '23505') || (err instanceof AppError && err.code === 'booking_not_payable');
    const existing = lostRace ? await findSale(db, input.requestId) : undefined;
    if (existing) return existing;
    throw err;
  }
}

export async function getSummary(db: Db, date: string): Promise<DaySummary> {
  const [row] = await db.query<DaySummary>(
    `select (select coalesce(sum(total), 0)::int from sales where sold_on = $1) as revenue,
            (select count(*)::int from sales where sold_on = $1) as transactions,
            (select coalesce(sum(end_hour - start_hour), 0)::int from bookings
             where play_date = $1 and status <> 'cancelled') as "courtHours"`, [date]);
  return row!;
}

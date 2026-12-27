import { randomInt } from 'node:crypto';
import {
  addDays, BOOKING_WINDOW_DAYS, bookingTotal, CANCEL_NOTICE_HOURS,
  type BookingReceipt, type BusySlot, type Court, type OwnBooking, type Schedule, type StaffBooking,
} from '../shared/domain.ts';
import { venueTime } from './clock.ts';
import { hasPgCode, type Db } from './db.ts';
import { AppError } from './errors.ts';

/** Booking yang menunggu QRIS: jamnya ditahan sampai holdUntil. */
export interface Hold { orderId: string; expiresAt: Date; holdUntil: Date }
export interface NewBooking {
  courtId: number; date: string; startHour: number; endHour: number; name: string; phone: string;
}

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const makeCode = () =>
  Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');

/** Jadwal publik: tidak pernah memuat nama atau nomor pemesan. */
export async function getSchedule(db: Db, date: string, now: Date): Promise<Omit<Schedule, 'online'>> {
  const [courts, busy] = await Promise.all([
    db.query<Court>('select id, name from courts order by id'),
    db.query<BusySlot>(
      `select court_id as "courtId", start_hour as "startHour", end_hour as "endHour"
       from bookings where play_date = $1 and status <> 'cancelled' and not (status = 'held' and hold_until <= $2)
       order by court_id, start_hour`, [date, now.toISOString()]),
  ]);
  return { date, ...venueTime(now), courts, busy };
}

export async function createBooking(db: Db, input: NewBooking, now: Date, hold?: Hold): Promise<BookingReceipt> {
  const { today, currentHour } = venueTime(now);
  if (input.date < today || (input.date === today && input.startHour <= currentHour))
    throw new AppError(422, 'slot_passed', 'Jam itu sudah lewat. Pilih jam berikutnya.');
  if (input.date >= addDays(today, BOOKING_WINDOW_DAYS))
    throw new AppError(422, 'too_early', `Pemesanan dibuka ${BOOKING_WINDOW_DAYS} hari ke depan.`);

  const [court] = await db.query<Court>('select id, name from courts where id = $1', [input.courtId]);
  if (!court) throw new AppError(404, 'court_not_found', 'Lapangan tidak ditemukan.');

  const total = bookingTotal(input.date, input.startHour, input.endHour);
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = makeCode();
    try {
      await db.query(
        `with b as (
           insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total, status, hold_until)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id, total
         )
         insert into payments (order_id, booking_id, amount, expires_at)
         select $11::text, b.id, b.total, $12::timestamptz from b where $11::text is not null`,
        [code, court.id, input.date, input.startHour, input.endHour, input.name, input.phone, total,
          hold ? 'held' : 'booked', hold?.holdUntil.toISOString() ?? null, hold?.orderId ?? null, hold?.expiresAt.toISOString() ?? null]);
      return {
        code, courtName: court.name, date: input.date,
        startHour: input.startHour, endHour: input.endHour, total,
      };
    } catch (err) {
      if (hasPgCode(err, '23P01'))
        throw new AppError(409, 'slot_taken', 'Jam itu baru saja dipesan orang lain. Pilih jam lain.');
      if (!hasPgCode(err, '23505')) throw err; // 23505: kode acak kembar, coba lagi
    }
  }
  throw new AppError(503, 'code_exhausted', 'Kode booking gagal dibuat. Coba lagi.');
}

export function listBookings(db: Db, date: string): Promise<StaffBooking[]> {
  return db.query<StaffBooking>(
    `select b.id, b.code, c.name as "courtName", b.play_date::text as date, b.start_hour as "startHour",
            b.end_hour as "endHour", b.total, b.customer_name as "customerName", b.phone, b.status
     from bookings b join courts c on c.id = b.court_id
     where b.play_date = $1 and b.status <> 'cancelled' order by b.start_hour, b.court_id`, [date]);
}

export async function cancelBooking(db: Db, id: number): Promise<string> {
  const [row] = await db.query<{ date: string }>(
    `update bookings set status = 'cancelled' where id = $1 and status = 'booked' returning play_date::text as date`, [id]);
  if (!row)
    throw new AppError(409, 'not_cancellable', 'Booking ini sudah dibayar atau sudah dibatalkan.');
  return row.date;
}

export interface BookingKey { code: string; phone: string }

export async function findOwn(db: Db, key: BookingKey, now: Date): Promise<OwnBooking & { id: number }> {
  const [row] = await db.query<Omit<OwnBooking, 'cancellable'> & { id: number }>(
    `select b.id, b.code, c.name as "courtName", b.play_date::text as date, b.start_hour as "startHour",
            b.end_hour as "endHour", b.total, b.status, p.order_id as "orderId"
     from bookings b join courts c on c.id = b.court_id left join payments p on p.booking_id = b.id where b.code = $1 and b.phone = $2`, [key.code, key.phone]);
  // Pesan yang sama untuk kode salah dan nomor salah, supaya kode tidak bisa ditebak satu per satu.
  if (!row) throw new AppError(404, 'booking_not_found', 'Booking tidak ditemukan. Periksa kode dan nomor WhatsApp.');
  const { today, currentHour } = venueTime(now);
  const hoursLeft = (Date.parse(row.date) - Date.parse(today)) / 3_600_000 + row.startHour - currentHour;
  return { ...row, cancellable: row.status === 'held' || (row.status === 'booked' && hoursLeft > CANCEL_NOTICE_HOURS) };
}

export async function lookUpBooking(db: Db, key: BookingKey, now: Date): Promise<OwnBooking> {
  const { id: _id, ...own } = await findOwn(db, key, now);
  return own;
}

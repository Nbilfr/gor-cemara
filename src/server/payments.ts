import { randomBytes, randomUUID } from 'node:crypto';
import { QRIS_MINUTES, type BookingReceipt, type NewPayment, type PaymentView, type RefundDue } from '../shared/domain.ts';
import { cancelBooking, createBooking, type NewBooking } from './bookings.ts';
import { venueTime } from './clock.ts';
import { hasPgCode, type Db, type Queryable } from './db.ts';
import { AppError } from './errors.ts';
import type { Midtrans } from './midtrans.ts';

/** Jam dilepas satu menit setelah QR mati, supaya pembayaran di detik terakhir masih sempat tercatat. */
const GRACE_MS = 60_000;
/** Halaman bayar bertanya tiap beberapa detik; Midtrans cukup ditanya sesekali. */
const RECHECK_MS = 8_000;

interface Row {
  orderId: string; amount: number; paymentStatus: 'pending' | 'settled' | 'expired' | 'refund_due' | 'refunded'; qrUrl: string | null; expiresAt: Date;
  bookingId: number; bookingStatus: 'held' | 'booked' | 'paid' | 'cancelled'; holdUntil: Date | null; code: string; courtName: string; date: string; startHour: number; endHour: number;
}
const ROW = `select p.order_id as "orderId", p.amount, p.status as "paymentStatus", p.qr_url as "qrUrl", p.expires_at as "expiresAt",
    b.id as "bookingId", b.status as "bookingStatus", b.hold_until as "holdUntil", b.code, c.name as "courtName", b.play_date::text as date,
    b.start_hour as "startHour", b.end_hour as "endHour"
  from payments p join bookings b on b.id = p.booking_id join courts c on c.id = b.court_id`;

interface Log { error(err: unknown, message: string): void }

export class Payments {
  readonly #db: Db;
  readonly #gateway: Midtrans | null;
  readonly #log: Log;
  /** Dipanggil dengan tanggal yang papannya berubah. */
  readonly #changed: (date: string) => void;

  constructor(db: Db, gateway: Midtrans | null, log: Log, changed: (date: string) => void) {
    this.#db = db; this.#gateway = gateway; this.#log = log; this.#changed = changed;
  }

  get mode() { return this.#gateway?.mode ?? 'off'; }

  async book(input: NewBooking, method: 'venue' | 'qris', now: Date): Promise<BookingReceipt & { payment?: NewPayment }> {
    if (method === 'venue') return this.#claim(input, now, () => createBooking(this.#db, input, now));
    const gateway = this.#gateway;
    if (!gateway) throw new AppError(409, 'online_off', 'Pembayaran online belum tersedia. Pilih bayar di tempat.');

    const expiresAt = new Date(now.getTime() + QRIS_MINUTES * 60_000);
    // Nomor pesanan ikut menjadi alamat halaman bayar, jadi harus tidak bisa ditebak.
    const orderId = `GOR-${randomBytes(16).toString('hex')}`;
    const receipt = await this.#claim(input, now, () =>
      createBooking(this.#db, input, now, { orderId, expiresAt, holdUntil: new Date(expiresAt.getTime() + GRACE_MS) }));
    try {
      const qrUrl = await gateway.chargeQris({
        id: orderId, amount: receipt.total, minutes: QRIS_MINUTES, item: `${receipt.courtName} ${receipt.date} ${receipt.startHour}-${receipt.endHour}`,
      });
      await this.#db.query('update payments set qr_url = $2 where order_id = $1', [orderId, qrUrl]);
    } catch (err) {
      this.#log.error(err, 'QRIS gagal dibuat');
      // QR belum pernah tampil ke siapa pun, jadi jamnya aman dilepas saat itu juga.
      await this.#drop(orderId);
      throw new AppError(502, 'payment_unavailable', 'QRIS sedang tidak bisa dibuat. Coba lagi, atau pilih bayar di tempat.');
    }
    return { ...receipt, payment: { orderId, expiresAt: expiresAt.toISOString() } };
  }

  /** Kalau jamnya ditahan QR yang sudah mati, tahanan itu dibereskan dulu lalu dicoba sekali lagi. */
  async #claim(input: NewBooking, now: Date, insert: () => Promise<BookingReceipt>): Promise<BookingReceipt> {
    try { return await insert(); } catch (err) {
      if (!(err instanceof AppError) || err.code !== 'slot_taken') throw err;
      const stale = await this.#db.query<{ orderId: string }>(
        `select p.order_id as "orderId" from payments p join bookings b on b.id = p.booking_id
         where b.status = 'held' and b.hold_until <= $1 and b.court_id = $2 and b.play_date = $3 and b.start_hour < $5 and b.end_hour > $4`,
        [now.toISOString(), input.courtId, input.date, input.startHour, input.endHour]);
      if (!stale.length) throw err;
      for (const { orderId } of stale) await this.#trySync(orderId, now);
      return insert();
    }
  }

  async view(orderId: string, now: Date): Promise<PaymentView> {
    const [due] = await this.#db.query(
      `update payments set checked_at = $2 where order_id = $1 and status = 'pending' and (checked_at is null or checked_at <= $3) returning order_id`,
      [orderId, now.toISOString(), new Date(now.getTime() - RECHECK_MS).toISOString()]);
    if (due) await this.#trySync(orderId, now);
    const row = await this.#find(this.#db, orderId);
    if (!row) throw new AppError(404, 'payment_not_found', 'Pembayaran tidak ditemukan.');
    const { code, courtName, date, startHour, endHour, amount } = row;
    return {
      orderId, mode: this.mode, status: row.paymentStatus, qrUrl: row.paymentStatus === 'pending' ? row.qrUrl : null, expiresAt: row.expiresAt.toISOString(),
      secondsLeft: Math.max(0, Math.round((row.expiresAt.getTime() - now.getTime()) / 1000)), booking: { code, courtName, date, startHour, endHour, total: amount },
    };
  }

  /** Isi notifikasi hanya pemicu: tanda tangannya tidak mencakup status transaksi, jadi status selalu ditanyakan ke Midtrans. */
  async notified(n: { order_id: string; status_code: string; gross_amount: string; signature_key: string }, now: Date): Promise<'ok' | 'unknown'> {
    if (!this.#gateway) throw new AppError(404, 'online_off', 'Pembayaran online tidak aktif.');
    if (!this.#gateway.signatureValid(n)) throw new AppError(403, 'bad_signature', 'Tanda tangan tidak cocok.');
    if (!(await this.#find(this.#db, n.order_id))) return 'unknown';
    try { await this.sync(n.order_id, now); } catch (err) {
      this.#log.error(err, 'Notifikasi belum bisa diproses');
      throw new AppError(503, 'try_again', 'Status belum bisa dipastikan.'); // 503 membuat Midtrans mengulang sampai empat kali
    }
    return 'ok';
  }

  /** Menyamakan catatan kita dengan status di Midtrans. Aman dipanggil berulang dan bersamaan. */
  async sync(orderId: string, now: Date): Promise<void> {
    const row = await this.#find(this.#db, orderId);
    if (!row || (row.paymentStatus !== 'pending' && row.paymentStatus !== 'expired')) return;
    const late = row.holdUntil !== null && row.holdUntil <= now;
    if (!this.#gateway) { if (late) await this.#drop(orderId); return; }
    let remote = await this.#gateway.status(orderId);
    if (remote.state === 'pending') {
      if (!late) return;
      if (await this.#gateway.expire(orderId)) remote = { state: 'dead' };
      else remote = await this.#gateway.status(orderId);
    }
    if (remote.state === 'paid') {
      if (remote.amount !== row.amount) throw new Error(`${orderId}: dibayar ${remote.amount}, seharusnya ${row.amount}`);
      await this.#settle(orderId, remote.transactionId, now);
    } else if (remote.state === 'dead' || (remote.state === 'gone' && late)) await this.#drop(orderId);
  }

  /** Membereskan semua tahanan yang lewat waktu. Tidak ada proses latar di hosting serverless, jadi dijalankan saat kasir membuka daftarnya. */
  async sweep(now: Date): Promise<void> {
    const rows = await this.#db.query<{ orderId: string }>(
      `select p.order_id as "orderId" from payments p join bookings b on b.id = p.booking_id
       where b.status = 'held' and b.hold_until <= $1 order by b.hold_until limit 10`, [now.toISOString()]);
    await Promise.all(rows.map((r) => this.#trySync(r.orderId, now)));
  }

  /** Membatalkan booking, termasuk yang masih menunggu QRIS. QR dimatikan dulu supaya tidak bisa dibayar setelah batal. */
  async cancel(bookingId: number, now: Date): Promise<void> {
    const [held] = await this.#db.query<{ orderId: string }>(
      `select p.order_id as "orderId" from payments p join bookings b on b.id = p.booking_id where b.id = $1 and b.status = 'held'`, [bookingId]);
    if (!held) { this.#changed(await cancelBooking(this.#db, bookingId)); return; }
    try {
      if (this.#gateway && !(await this.#gateway.expire(held.orderId))) await this.sync(held.orderId, now);
      else await this.#drop(held.orderId);
    } catch (err) {
      this.#log.error(err, 'QRIS gagal dibatalkan');
      throw new AppError(502, 'payment_unavailable', 'QRIS belum bisa dibatalkan. Coba lagi sebentar.');
    }
    const row = await this.#find(this.#db, held.orderId);
    if (row?.bookingStatus !== 'cancelled') throw new AppError(409, 'already_paid', 'Booking ini baru saja dibayar, jadi tidak bisa dibatalkan.');
  }

  refundsDue(): Promise<RefundDue[]> {
    return this.#db.query<RefundDue>(
      `select p.order_id as "orderId", p.amount, p.transaction_id as "transactionId", b.code, b.customer_name as "customerName", b.phone, b.play_date::text as date
       from payments p join bookings b on b.id = p.booking_id where p.status = 'refund_due' order by p.paid_at`);
  }

  async refunded(orderId: string): Promise<void> {
    const rows = await this.#db.query(`update payments set status = 'refunded' where order_id = $1 and status = 'refund_due' returning order_id`, [orderId]);
    if (!rows.length) throw new AppError(409, 'not_refundable', 'Pengembalian ini sudah dicatat.');
  }

  async #trySync(orderId: string, now: Date): Promise<void> {
    try { await this.sync(orderId, now); } catch (err) { this.#log.error(err, 'Status pembayaran belum bisa dicek'); }
  }

  async #find(q: Queryable, orderId: string, lock = false): Promise<Row | undefined> {
    const [row] = await q.query<Row>(`${ROW} where p.order_id = $1${lock ? ' for update of p, b' : ''}`, [orderId]);
    return row;
  }

  async #settle(orderId: string, transactionId: string, now: Date): Promise<void> {
    const date = await this.#db.tx(async (q) => {
      const row = await this.#find(q, orderId, true);
      if (!row || (row.paymentStatus !== 'pending' && row.paymentStatus !== 'expired')) return null;
      const seated = row.bookingStatus === 'held' ? await take(q, row) : row.bookingStatus === 'cancelled' && !started(row, now) && (await take(q, row));
      await q.query('update payments set status = $2, transaction_id = $3, paid_at = $4 where order_id = $1',
        [orderId, seated ? 'settled' : 'refund_due', transactionId, now.toISOString()]);
      if (!seated) return null;
      await q.query(`insert into sales (request_id, booking_id, method, total, received, sold_on) values ($1, $2, 'qris', $3, $3, $4)`,
        [randomUUID(), row.bookingId, row.amount, venueTime(now).today]);
      return row.date;
    });
    if (date) this.#changed(date);
  }

  async #drop(orderId: string): Promise<void> {
    const date = await this.#db.tx(async (q) => {
      const row = await this.#find(q, orderId, true);
      if (row?.paymentStatus !== 'pending') return null;
      await q.query(`update payments set status = 'expired' where order_id = $1`, [orderId]);
      const [freed] = await q.query(`update bookings set status = 'cancelled', hold_until = null where id = $1 and status = 'held' returning id`, [row.bookingId]);
      return freed ? row.date : null;
    });
    if (date) this.#changed(date);
  }
}

const started = (row: Row, now: Date) => { const { today, currentHour } = venueTime(now); return row.date < today || (row.date === today && row.startHour <= currentHour); };

/** Booking yang sudah dilepas bisa hidup lagi, kecuali jamnya sudah diambil orang lain. */
async function take(q: Queryable, row: Row): Promise<boolean> {
  await q.query('savepoint seat');
  try {
    await q.query(`update bookings set status = 'paid', hold_until = null where id = $1`, [row.bookingId]);
    return true;
  } catch (err) {
    if (!hasPgCode(err, '23P01')) throw err;
    await q.query('rollback to savepoint seat');
    return false;
  }
}

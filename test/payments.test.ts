import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.ts';
import type { Db } from '../src/server/db.ts';
import { openEmbedded } from '../src/server/embedded.ts';
import { Midtrans, midtransFromEnv } from '../src/server/midtrans.ts';
import { seedCourts, seedStaff } from '../src/server/seed.ts';
import { fakeMidtrans } from './fake-midtrans.ts';

const DATE = '2027-01-06', START = Date.parse('2027-01-06T03:00:00Z'); // 10.00 WIB
const password = randomUUID(), serverKey = randomUUID(), signatureKey = randomUUID();
let db: Db, app: FastifyInstance, cookies: Record<string, string>, clock = START;
let midtrans: Awaited<ReturnType<typeof fakeMidtrans>>;

const book = (over: object = {}) => app.inject({
  method: 'POST', url: '/api/bookings',
  payload: { courtId: 1, date: DATE, startHour: 18, endHour: 20, name: 'Tes', phone: '081200000000', payment: 'qris', ...over },
});
const order = async () => { const r = await book(); assert.equal(r.statusCode, 201, r.body); return r.json().payment.orderId as string; };
const view = async (id: string) => (await app.inject({ url: `/api/payments/${id}` })).json();
const notify = (payload: object) => app.inject({ method: 'POST', url: '/api/payments/midtrans', payload });
const staff = async (path: string) => (await app.inject({ url: `/api/staff/${path}`, cookies })).json();
const minutes = (n: number) => { clock = START + n * 60_000; };

before(async () => {
  db = await openEmbedded();
  await seedStaff(db, 'kasir', password);
  await seedCourts(db);
  midtrans = await fakeMidtrans(serverKey, signatureKey);
  const gateway = new Midtrans({ mode: 'sandbox', serverKey, signatureKey, baseUrl: midtrans.url });
  app = await buildApp({ db, gateway, limits: false, now: () => new Date(clock) });
  const res = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'kasir', password } });
  cookies = { gor_session: res.cookies[0]!.value };
});
beforeEach(async () => {
  await db.query('truncate sale_items, sales, payments, bookings');
  midtrans.orders.clear();
  Object.assign(midtrans.state, { down: false, loseNextReply: false, charges: 0, statusCalls: 0, paidAmount: null });
  clock = START;
});
after(async () => { await app.close(); await midtrans.close(); await db.close(); });

test('QRIS menahan jam, mengirim tagihan yang benar, lalu lunas lewat notifikasi', async () => {
  const id = await order();
  const sent = midtrans.state.lastCharge as Record<string, unknown>;
  assert.equal(sent.payment_type, 'qris');
  assert.deepEqual(sent.transaction_details, { order_id: id, gross_amount: 140_000 });
  assert.deepEqual(sent.custom_expiry, { expiry_duration: 15, unit: 'minute' });
  assert.equal((await book({ payment: 'venue' })).statusCode, 409);
  const waiting = await view(id);
  assert.equal(waiting.status, 'pending');
  assert.equal(waiting.secondsLeft, 900);
  assert.match(waiting.qrUrl, /qr-code$/);

  midtrans.set(id, 'settlement');
  assert.equal((await notify(midtrans.notification(id))).statusCode, 200);
  assert.equal((await view(id)).status, 'settled');
  assert.deepEqual(await staff(`summary?date=${DATE}`), { revenue: 140_000, transactions: 1, courtHours: 2 });
  assert.equal((await staff(`bookings?date=${DATE}`))[0].status, 'paid');
});

test('notifikasi yang datang berkali-kali dan bersamaan dicatat sekali', async () => {
  const id = await order();
  midtrans.set(id, 'settlement');
  await Promise.all(Array.from({ length: 5 }, () => notify(midtrans.notification(id))));
  await notify(midtrans.notification(id));
  assert.equal((await staff(`summary?date=${DATE}`)).transactions, 1);
});

test('tanda tangan palsu ditolak, dan isi notifikasi tidak dipercaya', async () => {
  const id = await order();
  assert.equal((await notify(midtrans.notification(id, 'kunci-lain'))).statusCode, 403);
  // Tanda tangan sah, tapi Midtrans sendiri bilang belum dibayar.
  assert.equal((await notify({ ...midtrans.notification(id), transaction_status: 'settlement' })).statusCode, 200);
  assert.equal((await view(id)).status, 'pending');
});

test('nominal yang tidak sama tidak pernah dianggap lunas', async () => {
  const id = await order();
  midtrans.set(id, 'settlement'); midtrans.state.paidAmount = 1_000;
  assert.equal((await notify(midtrans.notification(id))).statusCode, 503);
  assert.equal((await staff(`summary?date=${DATE}`)).transactions, 0);
});

test('tanpa notifikasi, halaman bayar menanyakan status sendiri dengan jeda', async () => {
  const id = await order();
  await Promise.all([view(id), view(id), view(id)]);
  assert.equal(midtrans.state.statusCalls, 1);
  midtrans.set(id, 'settlement'); clock += 9_000;
  assert.equal((await view(id)).status, 'settled');
});

test('QR yang lewat waktu dimatikan dan jamnya bisa dipesan orang lain', async () => {
  const id = await order();
  minutes(15.5);
  assert.equal((await book({ payment: 'venue' })).statusCode, 409); // masih masa tenggang
  minutes(17);
  assert.equal((await app.inject({ url: `/api/schedule?date=${DATE}` })).json().busy.length, 0);
  assert.equal((await book({ payment: 'venue' })).statusCode, 201);
  assert.equal(midtrans.orders.get(id)!.status, 'expire');
  assert.equal((await view(id)).status, 'expired');
});

test('kalau ternyata sudah dibayar, jam yang lewat waktu tidak diberikan ke orang lain', async () => {
  const id = await order();
  midtrans.set(id, 'settlement'); minutes(17);
  assert.equal((await book({ payment: 'venue' })).statusCode, 409);
  assert.equal((await view(id)).status, 'settled');
});

test('pembayaran terlambat menghidupkan booking kalau jamnya masih kosong', async () => {
  const id = await order();
  minutes(17); await staff(`bookings?date=${DATE}`);
  assert.equal((await view(id)).status, 'expired');
  midtrans.set(id, 'settlement');
  await notify(midtrans.notification(id));
  assert.equal((await view(id)).status, 'settled');
  assert.equal((await staff(`bookings?date=${DATE}`)).length, 1);
});

test('pembayaran terlambat untuk jam yang sudah diambil masuk daftar pengembalian', async () => {
  const id = await order();
  minutes(17); await book({ payment: 'venue' });
  midtrans.set(id, 'settlement');
  await notify(midtrans.notification(id));
  assert.equal((await view(id)).status, 'refund_due');
  assert.equal((await staff(`summary?date=${DATE}`)).revenue, 0);
  assert.equal((await staff('refunds'))[0].amount, 140_000);
  const done = () => app.inject({ method: 'POST', url: `/api/staff/refunds/${id}`, cookies });
  assert.equal((await done()).statusCode, 204);
  assert.equal((await done()).statusCode, 409);
  assert.equal((await staff('refunds')).length, 0);
});

test('pembayaran yang baru masuk setelah jam main harus dikembalikan', async () => {
  const id = await order();
  minutes(17); await staff(`bookings?date=${DATE}`);
  midtrans.set(id, 'settlement'); minutes(8 * 60 + 5);
  await notify(midtrans.notification(id));
  assert.equal((await view(id)).status, 'refund_due');
});

test('Midtrans mati saat memesan: jam langsung dilepas', async () => {
  midtrans.state.down = true;
  assert.equal((await book()).json().code, 'payment_unavailable');
  assert.equal((await book({ payment: 'venue' })).statusCode, 201);
});

test('Midtrans mati saat jam lewat waktu: jam tetap ditahan karena statusnya belum pasti', async () => {
  const id = await order();
  minutes(17); midtrans.state.down = true;
  assert.equal((await book({ payment: 'venue' })).statusCode, 409);
  assert.equal((await notify(midtrans.notification(id))).statusCode, 503);
});

test('jawaban yang hilang di jalan diulang tanpa membuat tagihan kedua', async () => {
  midtrans.state.loseNextReply = true;
  await order();
  assert.equal(midtrans.state.charges, 1);
});

test('pemain bisa membatalkan sebelum bayar, dan QR-nya ikut mati', async () => {
  const receipt = (await book()).json();
  const cancel = () => app.inject({ method: 'POST', url: '/api/bookings/cancel', payload: { code: receipt.code, phone: '081200000000' } });
  assert.equal((await cancel()).json().status, 'cancelled');
  assert.equal(midtrans.orders.get(receipt.payment.orderId)!.status, 'expire');
});

test('pembatalan kalah dari pembayaran yang baru masuk', async () => {
  const receipt = (await book()).json();
  midtrans.set(receipt.payment.orderId, 'settlement');
  const res = await app.inject({ method: 'POST', url: '/api/bookings/cancel', payload: { code: receipt.code, phone: '081200000000' } });
  assert.equal(res.json().code, 'already_paid');
  assert.equal((await view(receipt.payment.orderId)).status, 'settled');
});

test('kasir tidak bisa melunasi booking yang sedang menunggu QRIS', async () => {
  await order();
  const [row] = await staff(`bookings?date=${DATE}`);
  const res = await app.inject({ method: 'POST', url: '/api/staff/sales', cookies, payload: { requestId: randomUUID(), bookingId: row.id, items: [], method: 'cash', received: 200_000 } });
  assert.equal(res.statusCode, 409);
});

test('tanpa kunci, QRIS tidak ditawarkan dan bayar di tempat tetap jalan', async () => {
  const plain = await buildApp({ db, limits: false, now: () => new Date(clock) });
  const send = (payment: string) => plain.inject({ method: 'POST', url: '/api/bookings', payload: { courtId: 2, date: DATE, startHour: 18, endHour: 19, name: 'Tes', phone: '081200000000', payment } });
  assert.equal((await plain.inject({ url: `/api/schedule?date=${DATE}` })).json().online, 'off');
  assert.equal((await send('qris')).json().code, 'online_off');
  assert.equal((await send('venue')).statusCode, 201);
  await plain.close();
});

test('konfigurasi setengah jadi ditolak saat start', () => {
  assert.equal(midtransFromEnv({}), null);
  assert.throws(() => midtransFromEnv({ MIDTRANS_SERVER_KEY: 'a' }), /dua-duanya/);
  assert.throws(() => midtransFromEnv({ MIDTRANS_SERVER_KEY: 'a', MIDTRANS_SIGNATURE_KEY: 'b', MIDTRANS_MODE: 'live' }), /sandbox atau production/);
  assert.equal(midtransFromEnv({ MIDTRANS_SERVER_KEY: 'a', MIDTRANS_SIGNATURE_KEY: 'b' })!.mode, 'sandbox');
});

test('penjualan QRIS diekspor dengan order id Midtrans, tanpa yang tunai atau harus dikembalikan', async () => {
  const id = await order();
  minutes(3); midtrans.set(id, 'settlement');
  await notify(midtrans.notification(id));
  for (const method of ['qris', 'cash']) {
    await db.query("insert into sales (request_id, method, total, received, sold_on, created_at) values ($1, $2, 5000, 5000, $3, '2027-01-06T04:00:00Z')", [randomUUID(), method, DATE]);
  }
  const res = await app.inject({ url: '/api/staff/qris.csv?days=7', cookies });
  assert.match(String(res.headers['content-type']), /text\/csv/);
  const [header, online, desk, ...rest] = res.body.split('\n');
  assert.equal(header, 'no_nota,waktu,nominal,ref_qris');
  assert.match(online!, new RegExp(`^GOR-\\d+,2027-01-06 10:03:00,140000,${id}$`));
  assert.match(desk!, /^GOR-\d+,2027-01-06 11:00:00,5000,$/);
  assert.deepEqual(rest, ['']);
  assert.equal((await app.inject({ url: '/api/staff/qris.csv?days=7' })).statusCode, 401);
});

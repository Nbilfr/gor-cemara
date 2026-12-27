import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.ts';
import type { Db } from '../src/server/db.ts';
import { removeFabricatedData } from '../src/server/cleanup.ts';
import { openEmbedded } from '../src/server/embedded.ts';
import { seedCourts, seedStaff } from '../src/server/seed.ts';

const DATE = '2027-01-06';
const password = randomUUID();
let db: Db;
let app: FastifyInstance;
let cookies: Record<string, string>;

const booking = (over: object = {}) => ({
  courtId: 1, date: DATE, startHour: 18, endHour: 20, name: 'Tes', phone: '0812 0000 0000', ...over,
});
const book = (over?: object) => app.inject({ method: 'POST', url: '/api/bookings', payload: booking(over) });
const sell = (payload: object) => app.inject({ method: 'POST', url: '/api/staff/sales', cookies, payload });
const staffGet = async (path: string) => (await app.inject({ url: `/api/staff/${path}`, cookies })).json();

before(async () => {
  db = await openEmbedded();
  await seedStaff(db, 'kasir', password);
  app = await buildApp({ db, limits: false, now: () => new Date('2027-01-06T03:00:00Z') }); // 10.00 WIB
  const res = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'kasir', password } });
  cookies = { gor_session: res.cookies[0]!.value };
});
beforeEach(async () => {
  await db.query('truncate sale_items, sales, payments, bookings, products, courts');
  await seedCourts(db);
  await db.query(`insert into products (id, name, price, stock) values (1,'Kok satuan',12000,60),(8,'Handuk kecil',25000,3)`);
});
after(async () => { await app.close(); await db.close(); });

test('dari sepuluh permintaan serentak untuk slot yang sama, hanya satu berhasil', async () => {
  const codes = (await Promise.all(Array.from({ length: 10 }, () => book()))).map((r) => r.statusCode);
  assert.equal(codes.filter((c) => c === 201).length, 1);
  assert.equal(codes.filter((c) => c === 409).length, 9);
});

test('tumpang tindih sebagian ditolak, jam yang bersambung diterima', async () => {
  assert.equal((await book()).statusCode, 201);
  assert.equal((await book({ startHour: 19, endHour: 21 })).statusCode, 409);
  assert.equal((await book({ startHour: 20, endHour: 21 })).statusCode, 201);
  assert.equal((await book({ courtId: 2 })).statusCode, 201);
});

test('input yang salah ditolak', async () => {
  assert.equal((await book({ startHour: 10, endHour: 11 })).statusCode, 422);
  assert.equal((await book({ date: '2027-01-20' })).statusCode, 422);
  assert.equal((await book({ startHour: 17, endHour: 21 })).statusCode, 400);
  assert.equal((await book({ phone: '12345' })).statusCode, 400);
  assert.equal((await book({ date: '2027-02-30' })).statusCode, 400);
  assert.equal((await book({ courtId: 99 })).statusCode, 404);
});

test('jadwal publik tidak membocorkan data pemesan', async () => {
  await book({ name: 'Nama Rahasia' });
  const res = await app.inject({ url: `/api/schedule?date=${DATE}` });
  assert.equal(res.json().busy.length, 1);
  assert.doesNotMatch(res.body, /Rahasia|0812/);
});

test('data kasir butuh login', async () => {
  assert.equal((await app.inject({ url: `/api/staff/bookings?date=${DATE}` })).statusCode, 401);
  const bad = await app.inject({ method: 'POST', url: '/api/session', payload: { username: 'kasir', password: 'salah' } });
  assert.equal(bad.statusCode, 401);
});

test('booking batal membuka slotnya lagi', async () => {
  await book();
  const [row] = await staffGet(`bookings?date=${DATE}`);
  const res = await app.inject({ method: 'POST', url: `/api/staff/bookings/${row.id}/cancel`, cookies });
  assert.equal(res.statusCode, 204);
  assert.equal((await book()).statusCode, 201);
});

test('penjualan melunasi booking dan aman diulang', async () => {
  await book();
  const [row] = await staffGet(`bookings?date=${DATE}`);
  const payload = {
    requestId: randomUUID(), bookingId: row.id, items: [{ productId: 1, quantity: 2 }], method: 'cash', received: 200_000,
  };
  const first = await sell(payload);
  assert.equal(first.statusCode, 201);
  assert.equal(first.json().change, 36_000);
  assert.deepEqual((await sell(payload)).json(), first.json());
  assert.equal((await staffGet('products'))[0].stock, 58);
  assert.deepEqual(await staffGet(`summary?date=${DATE}`), { revenue: 164_000, transactions: 1, courtHours: 2 });
  assert.equal((await sell({ ...payload, requestId: randomUUID() })).statusCode, 409);
});

test('penjualan gagal tidak meninggalkan perubahan setengah jalan', async () => {
  await book();
  const [row] = await staffGet(`bookings?date=${DATE}`);
  const res = await sell({
    requestId: randomUUID(), bookingId: row.id, method: 'qris', received: 0,
    items: [{ productId: 1, quantity: 5 }, { productId: 8, quantity: 4 }],
  });
  assert.equal(res.json().code, 'out_of_stock');
  assert.equal((await staffGet('products'))[0].stock, 60);
  assert.equal((await staffGet(`bookings?date=${DATE}`))[0].status, 'booked');
});

test('pemain bisa cek dan membatalkan sendiri, hanya dengan kode dan nomor yang cocok', async () => {
  const { code } = (await book()).json();
  const own = (path: string, phone = '+6281200000000') =>
    app.inject({ method: 'POST', url: `/api/bookings/${path}`, payload: { code: code.toLowerCase(), phone } });
  assert.equal((await own('lookup', '081299999999')).statusCode, 404);
  assert.equal((await own('lookup')).json().cancellable, true);
  assert.equal((await own('cancel')).json().status, 'cancelled');
  assert.equal((await own('cancel')).statusCode, 409);
  assert.equal((await book()).statusCode, 201);
});

test('pembatalan mandiri ditutup 3 jam sebelum main', async () => {
  for (const [startHour, cancellable] of [[13, false], [14, true]] as const) {
    const { code } = (await book({ startHour, endHour: startHour + 1 })).json();
    const res = await app.inject({ method: 'POST', url: '/api/bookings/lookup', payload: { code, phone: '081200000000' } });
    assert.equal(res.json().cancellable, cancellable);
  }
});

test('laporan memisahkan sewa dan barang, dan mengabaikan hari ini', async () => {
  await sell({ requestId: randomUUID(), items: [{ productId: 1, quantity: 1 }], method: 'qris', received: 0 });
  await db.query(`insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total, status)
    values ('LAMA01', 1, '2027-01-05', 18, 20, 'Tes', '081200000000', 140000, 'paid')`);
  const [b] = await db.query<{ id: number }>(`select id from bookings where code = 'LAMA01'`);
  const [s] = await db.query<{ id: number }>(`insert into sales (request_id, booking_id, method, total, received, sold_on)
    values ($1, $2, 'qris', 164000, 164000, '2027-01-05') returning id`, [randomUUID(), b!.id]);
  await db.query('insert into sale_items values ($1, 1, 2, 12000)', [s!.id]);
  const report = await staffGet('report?days=7');
  assert.equal(report.daily.length, 7);
  assert.deepEqual(report.daily.at(-1), { date: '2027-01-05', court: 140_000, goods: 24_000 });
  assert.equal(report.hours.find((h: { hour: number }) => h.hour === 18).occupancy, 1 / 28);
  assert.equal(report.topProducts[0].quantity, 2);
});

test('perubahan jadwal disiarkan ke halaman yang terbuka', async () => {
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const abort = new AbortController();
  const res = await fetch(`${url}/api/schedule/events`, { signal: abort.signal });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  await reader.read();
  await book();
  assert.equal((await reader.read()).value, `data: ${DATE}\n\n`);
  abort.abort();
});

test('kasir mengisi barang sendiri, nama yang sama diperbarui', async () => {
  const save = (payload: object) => app.inject({ method: 'POST', url: '/api/staff/products', cookies, payload });
  assert.equal((await save({ name: 'Grip', price: 15_000, stock: 10 })).statusCode, 204);
  assert.equal((await save({ name: 'Grip', price: 17_000, stock: 4 })).statusCode, 204);
  assert.equal((await save({ name: 'Grip', price: -1, stock: 4 })).statusCode, 400);
  const grips = (await staffGet('products')).filter((p: { name: string }) => p.name === 'Grip');
  assert.deepEqual(grips, [{ id: 9, name: 'Grip', price: 17_000, stock: 4 }]);
});

test('data karangan versi lama dihapus tanpa menyentuh booking asli', async () => {
  const add = async (code: string, date: string, phone: string) => (await db.query<{ id: number }>(
    `insert into bookings (code, court_id, play_date, start_hour, end_hour, customer_name, phone, total, status)
     values ($1, 1, $2, 18, 20, 'Tes', $3, 140000, 'paid') returning id`, [code, date, phone]))[0]!.id;
  const sale = async (bookingId: number, product: number) => {
    const [s] = await db.query<{ id: number }>(`insert into sales (request_id, booking_id, method, total, received, sold_on)
      values ($1, $2, 'qris', 140000, 140000, '2027-01-02') returning id`, [randomUUID(), bookingId]);
    await db.query('insert into sale_items values ($1, $2, 1, 12000)', [s!.id, product]);
  };
  await sale(await add('SIM27010203', '2027-01-02', '081200000000'), 8);
  await add('D2701063', '2027-01-03', '081200000000');
  await add('SIM00001', '2026-11-01', '081200000000'); // dua format dari versi paling awal
  await add('D12272', '2026-12-27', '081200000002');
  await add('D23456', '2026-12-28', '081200000002'); // bisa saja kode asli
  await sale(await add('DAB234', '2027-01-04', '081200000000'), 1);
  await add('SIM27010204', '2027-01-05', '081311112222');
  assert.equal(await removeFabricatedData(db), 4);
  assert.equal(await removeFabricatedData(db), 0);
  assert.deepEqual((await db.query<{ code: string }>('select code from bookings order by code')).map((r) => r.code), ['D23456', 'DAB234', 'SIM27010204']);
  await assert.rejects(add('SIM27010205', '2027-01-06', '081200000000'), { code: '23514' }); // tidak bisa diisi ulang
  assert.equal((await book({ courtId: 3 })).statusCode, 201);
  await db.query(`delete from bookings where court_id = 3`);
  assert.equal((await db.query('select id from sales')).length, 1);
  assert.deepEqual((await staffGet('products')).map((p: { id: number }) => p.id), [1]); // masih dipakai penjualan asli
});

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import { context } from '@opentelemetry/api';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { CANCEL_NOTICE_HOURS, CLOSE_HOUR, MAX_HOURS, OPEN_HOUR } from '../shared/domain.ts';
import { findStaff, logIn, logOut, SESSION_HOURS } from './auth.ts';
import {
  findOwn, getSchedule, listBookings, lookUpBooking,
} from './bookings.ts';
import { venueTime } from './clock.ts';
import { traced, type Db } from './db.ts';
import { AppError } from './errors.ts';
import { ScheduleFeed } from './events.ts';
import { exportQris } from './export.ts';
import type { Midtrans } from './midtrans.ts';
import { Payments } from './payments.ts';
import { getReport } from './report.ts';
import type { RequestTrace, Telemetry } from './telemetry.ts';
import { createSale, getSummary, listProducts, saveProduct } from './sales.ts';

const COOKIE = 'gor_session';
const dateQuery = z.object({ date: z.iso.date('Tanggal tidak valid.') });
const hour = z.number().int().min(OPEN_HOUR).max(CLOSE_HOUR);

const phone = z.string()
  .transform((v) => v.replace(/[\s.-]/g, '').replace(/^\+?62/, '0'))
  .pipe(z.string().regex(/^08\d{8,11}$/, 'Nomor WhatsApp harus diawali 08 dan berisi 10-13 angka.'));
const bookingKey = z.object({ code: z.string().trim().toUpperCase().min(4, 'Isi kode booking.').max(12), phone });

const bookingBody = z.object({
  courtId: z.number().int().positive(),
  date: z.iso.date('Tanggal tidak valid.'),
  startHour: hour,
  endHour: hour,
  name: z.string().trim().min(2, 'Isi nama pemesan.').max(60, 'Nama terlalu panjang.'),
  phone,
  payment: z.enum(['venue', 'qris']).default('venue'),
}).refine((b) => b.endHour > b.startHour && b.endHour - b.startHour <= MAX_HOURS, `Durasi 1 sampai ${MAX_HOURS} jam.`);

const saleBody = z.object({
  requestId: z.uuid(),
  bookingId: z.number().int().positive().optional(),
  items: z.array(z.object({
    productId: z.number().int().positive(),
    quantity: z.number().int().min(1).max(99),
  })).max(50),
  method: z.enum(['cash', 'qris']),
  received: z.number().int().min(0).max(100_000_000),
}).refine((s) => s.items.length > 0 || s.bookingId !== undefined, 'Belum ada yang dibayar.')
  .refine((s) => new Set(s.items.map((i) => i.productId)).size === s.items.length, 'Barang tercatat dua kali.');

const productBody = z.object({
  name: z.string().trim().min(2, 'Isi nama barang.').max(40, 'Nama barang terlalu panjang.'),
  price: z.number().int().min(0).max(10_000_000), stock: z.number().int().min(0).max(100_000),
});
const orderId = z.object({ orderId: z.string().regex(/^GOR-[0-9a-f]{32}$/, 'Nomor pembayaran tidak valid.') });
const notification = z.object({
  order_id: z.string().max(50), status_code: z.string().max(3), gross_amount: z.string().max(20), signature_key: z.string().regex(/^[0-9a-f]{128}$/i),
});

export interface AppOptions { db: Db; gateway?: Midtrans | null; telemetry?: Telemetry; now?: () => Date; secureCookie?: boolean; limits?: boolean; logger?: boolean; behindProxy?: boolean; live?: boolean; serveWeb?: boolean }

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { gateway = null, telemetry, now = () => new Date(), secureCookie = false, limits = true, logger = false, behindProxy = false, live = true, serveWeb = true } = options;
  const app = Fastify({ logger, bodyLimit: 32_768, trustProxy: behindProxy ? (_address, hop) => hop === 0 : false });
  const db = telemetry ? traced(options.db, telemetry) : options.db;
  if (telemetry) {
    const requests = new WeakMap<FastifyRequest, RequestTrace>();
    app.addHook('onRequest', (req, _reply, done) => {
      if (!req.url.startsWith('/api/')) return done();
      const request = telemetry.start(req.method);
      requests.set(req, request);
      if (request.context) context.with(request.context, done); else done();
    });
    // Konteksnya hilang selama isi permintaan dibaca, jadi dipasang lagi sebelum rute berjalan.
    app.addHook('preValidation', (req, _reply, done) => {
      const active = requests.get(req)?.context;
      if (active) context.with(active, done); else done();
    });
    app.addHook('onResponse', async (req, reply) => {
      const route = req.routeOptions.url;
      requests.get(req)?.end(route?.includes('*') ? undefined : route, reply.statusCode);
    });
  }
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  const feed = new ScheduleFeed();
  const payments = new Payments(db, gateway, app.log, (date) => feed.announce(date));
  app.addHook('preClose', async () => feed.close());
  const limit = (max: number) => (limits ? { config: { rateLimit: { max, timeWindow: '1 minute' } } } : {});

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ code: err.code, message: err.message });
    if (err instanceof ZodError)
      return reply.code(400).send({ code: 'invalid_input', message: err.issues[0]?.message ?? 'Data tidak valid.' });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status === 429)
      return reply.code(429).send({ code: 'rate_limited', message: 'Terlalu banyak percobaan. Tunggu satu menit.' });
    if (status < 500) return reply.code(status).send({ code: 'bad_request', message: 'Permintaan tidak valid.' });
    req.log.error(err);
    return reply.code(500).send({ code: 'internal', message: 'Server bermasalah. Coba lagi sebentar.' });
  });

  app.get('/api/health', async () => {
    await db.query('select 1');
    return { ok: true };
  });
  app.get('/api/schedule', async (req) => ({ ...(await getSchedule(db, dateQuery.parse(req.query).date, now())), online: payments.mode }));
  app.get('/api/schedule/events', (_req, reply) => {
    // 204 memberi tahu EventSource untuk berhenti menyambung ulang.
    if (!live) return reply.code(204).send();
    if (!feed.subscribe(reply)) throw new AppError(503, 'feed_full', 'Pembaruan langsung sedang penuh.');
  });
  app.post('/api/bookings', limit(10), async (req, reply) => {
    const { payment, ...input } = bookingBody.parse(req.body);
    const receipt = await payments.book(input, payment, now());
    feed.announce(receipt.date);
    return reply.code(201).send(receipt);
  });
  app.post('/api/bookings/lookup', limit(10), (req) => lookUpBooking(db, bookingKey.parse(req.body), now()));
  app.post('/api/bookings/cancel', limit(10), async (req) => {
    const key = bookingKey.parse(req.body);
    const { id, ...own } = await findOwn(db, key, now());
    if (!own.cancellable)
      throw new AppError(409, 'too_late', `Booking ini tidak bisa dibatalkan sendiri. Batasnya lebih dari ${CANCEL_NOTICE_HOURS} jam sebelum main dan belum dibayar.`);
    await payments.cancel(id, now());
    return { ...own, status: 'cancelled', cancellable: false };
  });

  app.get('/api/payments/:orderId', limit(60), (req) => payments.view(orderId.parse(req.params).orderId, now()));
  app.post('/api/payments/midtrans', async (req) => ({ result: await payments.notified(notification.parse(req.body), now()) }));

  app.post('/api/session', limit(8), async (req, reply) => {
    const { username, password } = z.object({
      username: z.string().min(1).max(60), password: z.string().min(1).max(200),
    }).parse(req.body);
    const token = await logIn(db, username, password);
    if (!token) throw new AppError(401, 'bad_credentials', 'Username atau password salah.');
    return reply
      .setCookie(COOKIE, token, {
        path: '/', httpOnly: true, sameSite: 'strict', secure: secureCookie, maxAge: SESSION_HOURS * 3600,
      })
      .send({ username });
  });

  const currentStaff = async (req: FastifyRequest) => {
    const token = req.cookies[COOKIE];
    return token ? findStaff(db, token) : null;
  };
  app.get('/api/session', async (req) => ({ username: await currentStaff(req) }));
  app.delete('/api/session', async (req, reply) => {
    const token = req.cookies[COOKIE];
    if (token) await logOut(db, token);
    return reply.clearCookie(COOKIE, { path: '/' }).code(204).send();
  });

  await app.register(async (staff) => {
    staff.addHook('onRequest', async (req) => {
      if (!(await currentStaff(req))) throw new AppError(401, 'login_required', 'Masuk dulu sebagai kasir.');
    });
    staff.get('/bookings', async (req) => {
      await payments.sweep(now());
      return listBookings(db, dateQuery.parse(req.query).date);
    });
    staff.post('/bookings/:id/cancel', async (req, reply) => {
      const { id } = z.object({ id: z.coerce.number().int().positive() }).parse(req.params);
      await payments.cancel(id, now());
      return reply.code(204).send();
    });
    staff.get('/refunds', () => payments.refundsDue());
    staff.post('/refunds/:orderId', async (req, reply) => {
      await payments.refunded(orderId.parse(req.params).orderId);
      return reply.code(204).send();
    });
    staff.get('/products', () => listProducts(db));
    staff.post('/products', async (req, reply) => {
      await saveProduct(db, productBody.parse(req.body));
      return reply.code(204).send();
    });
    staff.get('/summary', (req) => getSummary(db, dateQuery.parse(req.query).date));
    staff.get('/report', (req) => {
      const { days } = z.object({ days: z.enum(['7', '28']) }).parse(req.query);
      return getReport(db, Number(days), venueTime(now()).today);
    });
    staff.get('/qris.csv', async (req, reply) => {
      const { days } = z.object({ days: z.enum(['7', '28']) }).parse(req.query);
      const { name, csv } = await exportQris(db, Number(days), venueTime(now()).today);
      return reply.type('text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${name}"`).header('cache-control', 'private, no-store').send(csv);
    });
    staff.post('/sales', async (req, reply) =>
      reply.code(201).send(await createSale(db, saleBody.parse(req.body), now())));
  }, { prefix: '/api/staff' });

  const dist = fileURLToPath(new URL('../../dist', import.meta.url));
  const hasWeb = serveWeb && existsSync(dist);
  if (hasWeb) await app.register(import('@fastify/static'), { root: dist });
  app.setNotFoundHandler((req, reply) =>
    hasWeb && req.method === 'GET' && !req.url.startsWith('/api/')
      ? reply.sendFile('index.html')
      : reply.code(404).send({ code: 'not_found', message: 'Alamat tidak ditemukan.' }));
  return app;
}

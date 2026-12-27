import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setImmediate } from 'node:timers/promises';
import { after, before, beforeEach, test } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/server/app.ts';
import type { Db } from '../src/server/db.ts';
import { openEmbedded } from '../src/server/embedded.ts';
import { seedCourts } from '../src/server/seed.ts';
import { createTelemetry, describeQuery, type Telemetry } from '../src/server/telemetry.ts';

interface Attribute { key: string; value: { stringValue?: string; intValue?: number } }
interface Span { traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number; status: { code: number; message?: string }; attributes: Attribute[]; events: unknown[] }
let db: Db, app: FastifyInstance, telemetry: Telemetry, collector: Server, bodies: string[] = [], reply = 200;

before(async () => {
  collector = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += String(chunk);
    bodies.push(body); res.writeHead(reply, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise<void>((ready) => collector.listen(0, '127.0.0.1', ready));
  process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT = `http://127.0.0.1:${(collector.address() as AddressInfo).port}/v1/traces`;
  telemetry = createTelemetry({ service: 'gor-cemara' });
  db = await openEmbedded(); await seedCourts(db);
  app = await buildApp({ db, telemetry, limits: false, now: () => new Date('2027-01-06T03:00:00Z') });
});
beforeEach(() => { bodies = []; reply = 200; });
after(async () => { await app.close(); await db.close(); collector.close(); });

async function spans(): Promise<Span[]> {
  await setImmediate(); // onResponse berjalan sesaat setelah jawabannya diterima
  await telemetry.flush();
  return bodies.flatMap((b) => JSON.parse(b).resourceSpans.flatMap((r: { scopeSpans: { spans: Span[] }[] }) => r.scopeSpans.flatMap((s) => s.spans)));
}
const value = (s: Span, key: string) => { const v = s.attributes.find((a) => a.key === key)?.value; return v?.stringValue ?? v?.intValue; };

test('booking menghasilkan satu jejak berisi rute dan nama kueri, tanpa data pemesan', async () => {
  const res = await app.inject({
    method: 'POST', url: '/api/bookings?rahasia=satu', remoteAddress: '203.0.113.9', headers: { 'user-agent': 'Peramban-Uji', traceparent: `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01` },
    payload: { courtId: 1, date: '2027-01-06', startHour: 18, endHour: 20, name: 'Nama Rahasia', phone: '081234567890' },
  });
  assert.equal(res.statusCode, 201);
  const all = await spans(), root = all.find((s) => s.kind === 2)!, queries = all.filter((s) => s.kind === 3);
  assert.equal(root.name, 'POST /api/bookings');
  assert.equal(value(root, 'http.response.status_code'), 201);
  assert.ok(!root.parentSpanId); assert.notEqual(root.traceId, 'a'.repeat(32));
  assert.ok(queries.some((q) => q.name === 'INSERT payments'), queries.map((q) => q.name).join());
  assert.ok(queries.every((q) => q.parentSpanId === root.spanId && q.traceId === root.traceId));
  const allowed = new Set(['http.request.method', 'http.route', 'http.response.status_code', 'db.system.name', 'db.operation.name', 'db.collection.name', 'error.type']);
  for (const s of all) { assert.deepEqual(s.attributes.filter((a) => !allowed.has(a.key)), []); assert.deepEqual(s.events, []); }
  for (const secret of ['Nama Rahasia', '81234567890', '203.0.113.9', 'rahasia=', 'Peramban-Uji', res.json().code, '$1'])
    assert.ok(!bodies.join().includes(secret), `bocor: ${secret}`);
});
test('nilai di alamat tidak pernah ikut, juga untuk alamat yang tidak ada', async () => {
  await app.inject({ url: `/api/payments/GOR-${'c'.repeat(32)}` });
  await app.inject({ url: '/api/081234567890' });
  const names = (await spans()).filter((s) => s.kind === 2).map((s) => s.name).sort();
  assert.deepEqual(names, ['GET /api/payments/:orderId', 'GET rute tidak dikenal']);
  assert.ok(!bodies.join().includes('cccc') && !bodies.join().includes('0812'));
});
test('permintaan serentak tidak saling tercampur', async () => {
  await Promise.all(Array.from({ length: 20 }, () => app.inject({ url: '/api/schedule?date=2027-01-06' })));
  const all = await spans(), roots = all.filter((s) => s.kind === 2);
  assert.equal(new Set(roots.map((s) => s.traceId)).size, 20);
  const counts = roots.map((r) => all.filter((s) => s.parentSpanId === r.spanId && s.traceId === r.traceId).length);
  assert.ok(counts[0]! > 0 && counts.every((n) => n === counts[0]), counts.join());
});
test('Telusur yang menolak atau mati tidak mengganggu situs', async () => {
  reply = 403;
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
  await telemetry.flush().catch(() => undefined);
  collector.closeAllConnections(); await new Promise((done) => collector.close(done));
  assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
});
test('tanpa tujuan, atau di salinan milik orang lain, tidak ada yang dikirim', async () => {
  const home = { site: 'gor-cemara.vercel.app', telusur: 'https://telusur.example/api/v1/traces' };
  for (const env of [{}, { VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'salinan.vercel.app' }, { VERCEL_ENV: 'preview', VERCEL_PROJECT_PRODUCTION_URL: home.site }])
    assert.equal(createTelemetry({ service: 'x', home, env }).start('GET').context, null);
});
test('nama kueri hanya kata kerja dan tabel', () => {
  for (const [sql, operation, table] of [
    ["select set_config('app.workspace', $1, true)", 'SELECT', undefined],
    ["select id, extract(epoch from paid_at) from payments where name = 'from rahasia'", 'SELECT', 'payments'],
    ['insert into "sales" (a) values ($1)', 'INSERT', 'sales'], ['update bookings set a = 1 from payments', 'UPDATE', 'bookings'],
    ['delete from sessions where expires_at < now()', 'DELETE', 'sessions'], ['lock table products in exclusive mode', 'LOCK', 'products'],
    ['with old as (update payments set a = 1 returning id) insert into bookings (a) select id from old', 'INSERT', 'bookings'],
    ['\n  select 1', 'SELECT', undefined], ['vacuum rahasia', 'QUERY', undefined],
  ] as const) assert.deepEqual(describeQuery(sql), { operation, ...(table && { table }) }, sql);
});

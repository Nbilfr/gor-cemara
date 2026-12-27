import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from './app.ts';
import { openServer } from './db.ts';
import { Midtrans, midtransFromEnv } from './midtrans.ts';
import { createTelemetry } from './telemetry.ts';

const { DATABASE_URL } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi.');

const db = openServer(DATABASE_URL, 3);
const midtrans = midtransFromEnv(process.env);
const telemetry = createTelemetry({ service: 'gor-cemara', home: { site: 'gor-cemara.vercel.app', telusur: 'https://telusur-ivory.vercel.app/api/v1/traces' } });
// Siaran langsung butuh proses yang terus hidup, jadi di sini halaman memakai pembaruan berkala.
const app = await buildApp({ db, telemetry, gateway: midtrans && new Midtrans(midtrans), secureCookie: true, behindProxy: true, live: false, serveWeb: false, logger: true });
await app.ready();

export default function handler(req: IncomingMessage, res: ServerResponse): void {
  app.server.emit('request', req, res);
}

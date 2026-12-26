import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from './app.ts';
import { venueTime } from './clock.ts';
import { openServer } from './db.ts';
import { seedDemo } from './seed.ts';

const { DATABASE_URL, DEMO_DATA } = process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi.');

const db = openServer(DATABASE_URL, 3);
// Siaran langsung butuh proses yang terus hidup, jadi di sini halaman memakai pembaruan berkala.
const app = await buildApp({ db, secureCookie: true, behindProxy: true, live: false, serveWeb: false, logger: true });
await app.ready();

let seededFor = '';
async function keepDemoFresh(): Promise<void> {
  const { today } = venueTime(new Date());
  if (DEMO_DATA !== '1' || seededFor === today) return;
  await seedDemo(db, today);
  seededFor = today;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await keepDemoFresh().catch((err) => app.log.error(err, 'Data demo gagal diperbarui'));
  app.server.emit('request', req, res);
}

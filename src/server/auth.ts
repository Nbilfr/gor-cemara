import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db.ts';

const derive = promisify<string, Buffer, number, Buffer>(scrypt);
export const SESSION_HOURS = 12;

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${(await derive(password, salt, 64)).toString('hex')}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', hash = ''] = stored.split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await derive(password, Buffer.from(salt, 'hex'), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// Dipakai saat username tidak ada, supaya waktu responsnya tidak membocorkan hal itu.
const decoyHash = hashPassword(randomBytes(16).toString('hex'));

export async function logIn(db: Db, username: string, password: string): Promise<string | null> {
  const [staff] = await db.query<{ id: number; password_hash: string }>(
    'select id, password_hash from staff where username = $1', [username]);
  const valid = await verifyPassword(password, staff?.password_hash ?? (await decoyHash));
  if (!staff || !valid) return null;
  const token = randomBytes(32).toString('base64url');
  await db.query('delete from sessions where expires_at < now()');
  await db.query(
    `insert into sessions (token_hash, staff_id, expires_at) values ($1, $2, now() + interval '${SESSION_HOURS} hours')`,
    [hashToken(token), staff.id]);
  return token;
}

export async function findStaff(db: Db, token: string): Promise<string | null> {
  const [row] = await db.query<{ username: string }>(
    `select s.username from sessions x join staff s on s.id = x.staff_id
     where x.token_hash = $1 and x.expires_at > now()`, [hashToken(token)]);
  return row?.username ?? null;
}

export async function logOut(db: Db, token: string): Promise<void> {
  await db.query('delete from sessions where token_hash = $1', [hashToken(token)]);
}

import { hashPassword } from './auth.ts';
import type { Db } from './db.ts';

export async function seedCourts(db: Db): Promise<void> {
  await db.query(`insert into courts (id, name) values (1,'Lapangan 1'),(2,'Lapangan 2'),(3,'Lapangan 3'),(4,'Lapangan 4')
    on conflict do nothing`);
}

export async function seedStaff(db: Db, username: string, password: string): Promise<void> {
  await db.query(
    `insert into staff (username, password_hash) values ($1, $2)
     on conflict (username) do update set password_hash = excluded.password_hash`,
    [username, await hashPassword(password)]);
}

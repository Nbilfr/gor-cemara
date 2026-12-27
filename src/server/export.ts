import { addDays } from '../shared/domain.ts';
import type { Db } from './db.ts';

/**
 * Penjualan QRIS sebagai CSV dengan judul kolom yang langsung dikenali Selisih (https://selisih-omega.vercel.app).
 * Referensinya order id Midtrans, yang juga ada di laporan pencairan. QRIS yang dibayar di meja kasir tidak
 * punya referensi, jadi di sana dicocokkan lewat nominal dan waktu.
 */
export async function exportQris(db: Db, days: number, today: string): Promise<{ name: string; csv: string }> {
  const from = addDays(today, -days);
  const rows = await db.query<{ id: number; at: string; total: number; ref: string | null }>(
    `select s.id, to_char(coalesce(p.paid_at, s.created_at) at time zone 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') as at,
            s.total, p.order_id as ref
     from sales s left join payments p on p.booking_id = s.booking_id and p.status = 'settled'
     where s.method = 'qris' and s.total > 0 and s.sold_on between $1::date and $2::date order by s.id`, [from, today]);
  const lines = rows.map((r) => [`GOR-${r.id}`, r.at, r.total, r.ref ?? ''].join(','));
  return { name: `penjualan-qris-${from}-${today}.csv`, csv: ['no_nota,waktu,nominal,ref_qris', ...lines].join('\n') + '\n' };
}

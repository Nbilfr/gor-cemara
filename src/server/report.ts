import { addDays, CLOSE_HOUR, OPEN_HOUR, type Report } from '../shared/domain.ts';
import type { Db } from './db.ts';

/** Hanya hari yang sudah selesai, supaya hari ini yang belum penuh tidak terlihat seperti penurunan. */
export async function getReport(db: Db, days: number, today: string): Promise<Report> {
  const to = addDays(today, -1);
  const from = addDays(today, -days);
  const [daily, hours, topProducts, previous] = await Promise.all([
    db.query<Report['daily'][number]>(
      `with goods as (select sale_id, sum(quantity * unit_price) as amount from sale_items group by sale_id)
       select d::date::text as date,
              coalesce(sum(s.total - coalesce(g.amount, 0)), 0)::int as court,
              coalesce(sum(g.amount), 0)::int as goods
       from generate_series($1::date, $2::date, interval '1 day') d
       left join sales s on s.sold_on = d::date left join goods g on g.sale_id = s.id
       group by d order by d`, [from, to]),
    db.query<Report['hours'][number]>(
      `select h as hour,
              (count(b.id)::float8 / greatest(1, (select count(*) from courts) * $3::int)) as occupancy
       from generate_series($4::int, $5::int) h
       left join bookings b on b.play_date between $1::date and $2::date and b.status <> 'cancelled'
            and h >= b.start_hour and h < b.end_hour
       group by h order by h`, [from, to, days, OPEN_HOUR, CLOSE_HOUR - 1]),
    db.query<Report['topProducts'][number]>(
      `select p.name, sum(i.quantity)::int as quantity, sum(i.quantity * i.unit_price)::int as revenue
       from sale_items i join sales s on s.id = i.sale_id join products p on p.id = i.product_id
       where s.sold_on between $1::date and $2::date group by p.id, p.name order by revenue desc limit 5`, [from, to]),
    db.query<{ revenue: number }>(
      'select coalesce(sum(total), 0)::int as revenue from sales where sold_on between $1::date and $2::date',
      [addDays(from, -days), addDays(from, -1)]),
  ]);
  return { from, to, daily, hours, topProducts, previousRevenue: previous[0]!.revenue };
}

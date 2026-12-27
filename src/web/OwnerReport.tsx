import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { Report } from '../shared/domain.ts';
import { api, ApiError, messageOf } from './api.ts';
import { clock, dayName, dayNumber, fullDate, rupiah } from './format.ts';
import { StaffGate, type StaffSession } from './StaffGate.tsx';

export const OwnerReport = () => <StaffGate title="Laporan GOR Cemara">{(session) => <ReportPage {...session} />}</StaffGate>;

const percent = (n: number) => `${Math.round(n * 100)}%`;

function comparison(now: number, before: number, days: number): string {
  if (before === 0) return 'Belum ada periode sebelumnya untuk dibandingkan.';
  const change = (now - before) / before;
  if (Math.abs(change) < 0.005) return `Sama dengan ${days} hari sebelumnya.`;
  return `${change > 0 ? 'Naik' : 'Turun'} ${percent(Math.abs(change))} dari ${days} hari sebelumnya.`;
}

function ReportPage({ onExpired }: StaffSession) {
  const [days, setDays] = useState<7 | 28>(28);
  const [report, setReport] = useState<Report | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const abort = new AbortController();
    setError(''); setActive(null);
    api<Report>(`/staff/report?days=${days}`, { signal: abort.signal }).then(setReport).catch((err) => {
      if (abort.signal.aborted) return;
      if (err instanceof ApiError && err.status === 401) onExpired();
      else setError(messageOf(err));
    });
    return () => abort.abort();
    // onExpired dibuat ulang tiap render induk; hanya periode yang memicu muat ulang.
  }, [days]);

  if (!report) return <main className="gate"><p role={error ? 'alert' : undefined}>{error || 'Menyusun laporan…'}</p><Link to="/kasir">Kembali ke kasir</Link></main>;

  const total = report.daily.reduce((sum, d) => sum + d.court + d.goods, 0);
  const max = Math.max(1, ...report.daily.map((d) => d.court + d.goods));
  const maxHour = Math.max(0.01, ...report.hours.map((h) => h.occupancy));
  const played = report.hours.some((h) => h.occupancy > 0);
  const quietest = report.hours.reduce((a, b) => (b.occupancy < a.occupancy ? b : a));
  const picked = active === null ? undefined : report.daily[active];

  return (
    <div className="report">
      <header className="desk-head">
        <div><p className="brand">GOR Cemara</p><h1>Laporan pemilik</h1></div>
        <nav><Link to="/">Jadwal</Link><Link to="/kasir">Kasir</Link></nav>
      </header>
      <main className="report-body">
        <section className="wide headline">
          <div>
            <p>Uang masuk, {fullDate(report.from)} sampai {fullDate(report.to)}</p>
            <strong>{rupiah(total)}</strong>
            <p>{total === 0 && report.previousRevenue === 0 ? 'Belum ada penjualan. Laporan terisi mulai besok setelah transaksi pertama.' : comparison(total, report.previousRevenue, report.daily.length)}</p>
          </div>
          <div className="period" role="group" aria-label="Periode">
            {([7, 28] as const).map((d) => <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)}>{d} hari</button>)}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
          <p className="export"><a href={`/api/staff/qris.csv?days=${days}`} download>Unduh penjualan QRIS (CSV)</a> untuk dicocokkan dengan mutasi bank di <a href="https://selisih-omega.vercel.app">Selisih</a>.</p>
        </section>

        <section>
          <h2>Uang masuk per hari</h2>
          <p className="key"><span><i className="court-fill" />Sewa lapangan</span><span><i className="goods-fill" />Barang</span></p>
          <div className="columns" onMouseLeave={() => setActive(null)}>
            {report.daily.map((d, i) => (
              <button
                key={d.date} type="button" className={i === active ? 'active' : ''}
                aria-label={`${fullDate(d.date)}: sewa ${rupiah(d.court)}, barang ${rupiah(d.goods)}`}
                onMouseEnter={() => setActive(i)} onFocus={() => setActive(i)} onClick={() => setActive(i)}
              >
                {d.goods > 0 && <i className="goods-fill" style={{ height: `${(d.goods / max) * 94}%` }} />}
                {d.court > 0 && <i className="court-fill" style={{ height: `${(d.court / max) * 94}%` }} />}
              </button>
            ))}
          </div>
          <div className="column-days" aria-hidden="true">
            {report.daily.map((d, i) => <span key={d.date}>{days === 7 ? `${dayName(d.date)} ${dayNumber(d.date)}` : i % 7 === 0 ? dayNumber(d.date) : ''}</span>)}
          </div>
          <p className="readout" aria-live="polite">
            {picked ? <><b>{fullDate(picked.date)}</b>: sewa {rupiah(picked.court)}, barang {rupiah(picked.goods)}</> : <span className="hint">Arahkan ke batang untuk melihat rinciannya.</span>}
          </p>
          <details>
            <summary>Lihat sebagai tabel</summary>
            <table>
              <thead><tr><th>Tanggal</th><th>Sewa</th><th>Barang</th></tr></thead>
              <tbody>{report.daily.map((d) => <tr key={d.date}><td>{fullDate(d.date)}</td><td>{rupiah(d.court)}</td><td>{rupiah(d.goods)}</td></tr>)}</tbody>
            </table>
          </details>
        </section>

        <section>
          <h2>Lapangan terisi per jam</h2>
          <p className="hint">{played ? `Paling sepi jam ${clock(quietest.hour)}.` : 'Belum ada booking pada periode ini.'}</p>
          <ul className="hours-chart">
            {report.hours.map((h) => (
              <li key={h.hour}><span>{clock(h.hour)}</span><span><i style={{ width: `${(h.occupancy / maxHour) * 100}%` }} /></span><b>{percent(h.occupancy)}</b></li>
            ))}
          </ul>
        </section>

        <section className="wide">
          <h2>Barang dengan penjualan terbesar</h2>
          {report.topProducts.length === 0 ? <p className="hint">Belum ada barang terjual.</p> : (
            <table>
              <thead><tr><th>Barang</th><th>Terjual</th><th>Uang masuk</th></tr></thead>
              <tbody>{report.topProducts.map((p) => <tr key={p.name}><td>{p.name}</td><td>{p.quantity}</td><td>{rupiah(p.revenue)}</td></tr>)}</tbody>
            </table>
          )}
        </section>
      </main>
    </div>
  );
}

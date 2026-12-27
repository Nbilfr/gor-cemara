import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { QRIS_MINUTES, type PaymentView } from '../shared/domain.ts';
import { api, ApiError, messageOf } from './api.ts';
import { CourtTicket } from './CourtTicket.tsx';
import { fullDate, range, rupiah } from './format.ts';

const POLL_MS = 3_000;
const TITLE = {
  pending: 'Bayar pakai QRIS', settled: 'Lunas. Sampai jumpa di lapangan.', expired: 'Waktu bayar habis',
  refund_due: 'Uangmu akan dikembalikan', refunded: 'Uangmu sudah dikembalikan',
};
const countdown = (s: number) => `${Math.floor(s / 60)}.${String(s % 60).padStart(2, '0')}`;

export function Payment() {
  const { orderId = '' } = useParams();
  const [payment, setPayment] = useState<PaymentView | null>(null);
  const [deadline, setDeadline] = useState(0);
  const [left, setLeft] = useState(0);
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [qrBroken, setQrBroken] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api<PaymentView>(`/payments/${encodeURIComponent(orderId)}`, signal ? { signal } : {});
      if (signal?.aborted) return;
      setPayment(next); setError('');
      // Sisa waktu dihitung server, jadi jam HP yang meleset tidak berpengaruh.
      setDeadline(performance.now() + next.secondsLeft * 1000); setLeft(next.secondsLeft);
    } catch (err) {
      if (signal?.aborted) return;
      if (err instanceof ApiError && (err.status === 404 || err.status === 400)) setMissing(true);
      else setError(messageOf(err));
    }
  }, [orderId]);

  const settled = missing || (payment !== null && payment.status !== 'pending');
  useEffect(() => {
    const abort = new AbortController();
    if (!settled) void load(abort.signal);
    const timer = settled ? undefined : setInterval(() => void load(abort.signal), POLL_MS);
    return () => { abort.abort(); clearInterval(timer); };
  }, [load, settled]);
  useEffect(() => {
    if (settled) return;
    const timer = setInterval(() => setLeft(Math.max(0, Math.round((deadline - performance.now()) / 1000))), 500);
    return () => clearInterval(timer);
  }, [deadline, settled]);
  useEffect(() => {
    document.title = payment ? `${TITLE[payment.status]} | GOR Cemara` : 'Pembayaran | GOR Cemara';
    return () => { document.title = 'GOR Cemara: pesan lapangan'; };
  }, [payment]);

  if (missing) return <main className="gate"><h1>Pembayaran tidak ditemukan</h1><p>Periksa lagi tautannya, atau <Link to="/booking">cari lewat kode booking</Link>.</p></main>;
  if (!payment) return <main className="gate"><p role={error ? 'alert' : undefined}>{error || 'Memuat pembayaran…'}</p></main>;

  const { booking, status, qrUrl } = payment;
  const waiting = status === 'pending';
  return (
    <div className="pay">
      <main className="pay-info">
        <p className="brand">GOR Cemara</p>
        <h1>{TITLE[status]}</h1>
        <div aria-live="polite">
          {waiting && (left > 0
            ? <p>Pindai kode QR dengan aplikasi bank atau dompet digital. Halaman ini berubah sendiri setelah uangnya masuk.</p>
            : <p>Waktu bayar habis. Kalau kamu sempat membayar, tunggu sebentar, statusnya sedang dicek.</p>)}
          {status === 'settled' && <p>Tunjukkan kode booking ke kasir saat datang.</p>}
          {status === 'expired' && <p>Jamnya sudah dibuka lagi untuk orang lain. Kalau uangmu terlanjur terpotong, simpan kode <b>{booking.code}</b> dan hubungi kasir.</p>}
          {status === 'refund_due' && <p>Pembayaranmu masuk setelah waktu bayar habis, dan jamnya sudah tidak bisa dipakai. Kasir akan mengembalikan {rupiah(booking.total)}. Sebutkan kode <b>{booking.code}</b> saat menghubungi.</p>}
          {status === 'refunded' && <p>Kasir sudah mencatat pengembalian {rupiah(booking.total)} untuk kode <b>{booking.code}</b>.</p>}
        </div>
        <dl className="facts">
          <div><dt>Total</dt><dd>{rupiah(booking.total)}</dd></div>
          {waiting && <div><dt>Sisa waktu</dt><dd className={left < 60 ? 'late' : ''}>{countdown(left)}</dd></div>}
        </dl>
        {waiting && <p>{booking.courtName}, {range(booking.startHour, booking.endHour)}<br />{fullDate(booking.date)}<br />Kode booking <b>{booking.code}</b></p>}
        {error && <p className="error" role="alert">{error}</p>}
        <nav className="foot-links"><Link to="/">{status === 'expired' ? 'Pilih jam lagi' : 'Kembali ke jadwal'}</Link>{waiting && <Link to="/booking">Batalkan booking</Link>}</nav>
      </main>
      <section className="pay-mat" aria-label={waiting ? 'Kode QR' : 'Booking'}>
        {waiting ? (
          <>
            {payment.mode === 'sandbox' && <p className="trial"><b>Mode uji.</b> QR ini hanya bisa dibayar lewat <a href="https://simulator.sandbox.midtrans.com/v2/qris/index" target="_blank" rel="noreferrer">simulator Midtrans</a>, bukan dengan uang asli.</p>}
            <div className="qr">
              {qrUrl && !qrBroken && left > 0
                ? <img src={qrUrl} alt={`Kode QRIS untuk membayar ${rupiah(booking.total)}`} onError={() => setQrBroken(true)} />
                : <p>{left === 0 ? 'QR sudah tidak berlaku' : <>Gambar QR gagal dimuat. <button type="button" onClick={() => setQrBroken(false)}>Coba lagi</button></>}</p>}
            </div>
            {qrUrl && left > 0 && <p className="same-phone">Bayar dari HP ini juga? <a href={qrUrl} target="_blank" rel="noreferrer">Buka gambar QR</a>, simpan, lalu pilih gambarnya dari menu QRIS di aplikasi pembayaranmu.</p>}
          </>
        ) : <CourtTicket booking={booking} cancelled={status !== 'settled'} />}
        {status === 'expired' && <p className="same-phone">QR berlaku {QRIS_MINUTES} menit sejak dipesan.</p>}
      </section>
    </div>
  );
}

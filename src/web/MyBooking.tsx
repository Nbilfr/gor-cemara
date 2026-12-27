import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { CANCEL_NOTICE_HOURS, type OwnBooking } from '../shared/domain.ts';
import { api, messageOf } from './api.ts';
import { CourtTicket } from './CourtTicket.tsx';
import { rupiah } from './format.ts';

export function MyBooking() {
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [booking, setBooking] = useState<OwnBooking | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function send(path: 'lookup' | 'cancel') {
    setBusy(true); setError('');
    try {
      setBooking(await api<OwnBooking>(`/bookings/${path}`, { method: 'POST', body: { code, phone } }));
    } catch (err) { setError(messageOf(err)); } finally { setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    void send('lookup');
  }

  return (
    <main className="gate">
      <p className="brand">GOR Cemara</p>
      <h1>Booking saya</h1>
      {booking ? (
        <div className="ticket" aria-live="polite">
          <CourtTicket booking={booking} cancelled={booking.status === 'cancelled'} />
          {booking.status === 'cancelled' && <p>Booking ini batal. Jamnya sudah dibuka lagi untuk orang lain.{booking.orderId && <> <Link to={`/bayar/${booking.orderId}`}>Lihat status pembayaran</Link></>}</p>}
          {booking.status === 'paid' && <p>Lunas, {rupiah(booking.total)}. Sampai jumpa di lapangan.</p>}
          {booking.status === 'held' && booking.orderId && <p>Jam ini ditahan sampai QRIS dibayar. <Link to={`/bayar/${booking.orderId}`}>Lanjutkan pembayaran {rupiah(booking.total)}</Link></p>}
          {booking.status === 'booked' && <p>Bayar di tempat: <b>{rupiah(booking.total)}</b></p>}
          {error && <p className="error" role="alert">{error}</p>}
          {booking.cancellable ? (
            <button type="button" className="primary" disabled={busy} onClick={() => {
              if (confirm('Batalkan booking ini? Jamnya langsung dibuka untuk orang lain.')) void send('cancel');
            }}>{busy ? 'Membatalkan…' : 'Batalkan booking'}</button>
          ) : booking.status === 'booked' && (
            <p className="hint">Pembatalan mandiri ditutup {CANCEL_NOTICE_HOURS} jam sebelum main. Hubungi kasir.</p>
          )}
        </div>
      ) : (
        <form onSubmit={submit}>
          <label>Kode booking<input required maxLength={12} autoComplete="off" autoCapitalize="characters" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} /></label>
          <label>Nomor WhatsApp saat memesan<input required type="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <button className="primary" disabled={busy}>{busy ? 'Mencari…' : 'Lihat booking'}</button>
        </form>
      )}
      <Link to="/">Kembali ke jadwal</Link>
    </main>
  );
}

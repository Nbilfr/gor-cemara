import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  addDays, BOOKING_WINDOW_DAYS, bookingTotal, isBusy, MAX_HOURS, nextSelection, QRIS_MINUTES,
  type BookingReceipt, type NewPayment, type Schedule, type Selection,
} from '../shared/domain.ts';
import { api, ApiError, messageOf } from './api.ts';
import { Board } from './Board.tsx';
import { CourtTicket } from './CourtTicket.tsx';
import { dayName, dayNumber, fullDate, range, rupiah, venueToday } from './format.ts';

const REFRESH_MS = 30_000; // cadangan bila siaran langsung terputus

export function Booking() {
  const [date, setDate] = useState(venueToday);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [method, setMethod] = useState<'venue' | 'qris'>('qris');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [receipt, setReceipt] = useState<BookingReceipt | null>(null);
  const [live, setLive] = useState(false);
  const navigate = useNavigate();
  const formRef = useRef<HTMLElement>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const next = await api<Schedule>(`/schedule?date=${date}`, signal ? { signal } : {});
      if (signal?.aborted) return;
      setSchedule(next);
      setLoadError('');
      setSelection((s) => {
        if (!s) return s;
        for (let h = s.startHour; h < s.endHour; h++) if (isBusy(next.busy, s.courtId, h)) return null;
        return s;
      });
    } catch (err) {
      if (!signal?.aborted) setLoadError(messageOf(err));
    }
  }, [date]);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    const timer = setInterval(() => void load(abort.signal), REFRESH_MS);
    return () => { abort.abort(); clearInterval(timer); };
  }, [load]);

  useEffect(() => {
    const feed = new EventSource('/api/schedule/events');
    feed.onopen = () => { setLive(true); void load(); };
    feed.onerror = () => setLive(false);
    feed.onmessage = (event) => { if (event.data === date) void load(); };
    return () => feed.close();
  }, [date, load]);

  const today = venueToday();
  const shown = schedule?.date === date ? schedule : null;
  const online = shown !== null && shown.online !== 'off';
  const court = shown?.courts.find((c) => c.id === selection?.courtId);

  function changeDate(next: string) {
    setDate(next); setSelection(null); setReceipt(null); setError('');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selection || sending) return;
    setSending(true); setError('');
    try {
      const made = await api<BookingReceipt & { payment?: NewPayment }>('/bookings', {
        method: 'POST', body: { ...selection, date, name, phone, payment: online ? method : 'venue' },
      });
      if (made.payment) { void navigate(`/bayar/${made.payment.orderId}`); return; }
      setReceipt(made);
      setSelection(null);
      await load();
    } catch (err) {
      setError(messageOf(err));
      if (err instanceof ApiError && err.code === 'slot_taken') { setSelection(null); await load(); }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="booking">
      <header className="intro">
        <p className="brand">GOR Cemara</p>
        <h1>Main jam berapa?</h1>
        <p>Pilih jam kosong di papan. Mau lebih lama? Pilih juga jam di sebelahnya, sampai {MAX_HOURS} jam.</p>
        <div className="dates" role="group" aria-label="Pilih tanggal">
          {Array.from({ length: BOOKING_WINDOW_DAYS }, (_, i) => addDays(today, i)).map((d) => (
            <button key={d} type="button" aria-pressed={d === date} aria-label={fullDate(d)} onClick={() => changeDate(d)}>
              <span>{d === today ? 'Kini' : dayName(d)}</span><b>{dayNumber(d)}</b>
            </button>
          ))}
        </div>
      </header>

      <main className="mat" aria-label="Papan jadwal">
        <div className="mat-head"><h2>{fullDate(date)}</h2>{live && <span>Jadwal diperbarui langsung</span>}</div>
        {loadError && <p className="mat-note" role="alert">{loadError} <button type="button" onClick={() => void load()}>Muat ulang</button></p>}
        {shown ? <Board schedule={shown} selection={selection} onPick={(c, h) => {
          setReceipt(null); setError(''); setSelection(nextSelection(selection, c, h));
        }} /> : !loadError && <p className="mat-note">Memuat jadwal…</p>}
      </main>

      <section className="order" ref={formRef} aria-live="polite">
        {receipt ? (
          <div className="ticket">
            <p>Lapangan sudah dipesan. Tunjukkan kode ini ke kasir.</p>
            <CourtTicket booking={receipt} />
            <p>Bayar di tempat: <b>{rupiah(receipt.total)}</b></p>
          </div>
        ) : selection && court ? (
          <form onSubmit={submit}>
            <h2>{court.name}, {range(selection.startHour, selection.endHour)}</h2>
            <label>Nama<input required minLength={2} maxLength={60} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>
            <label>Nomor WhatsApp<input required type="tel" autoComplete="tel" placeholder="0812…" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
            {online && (
              <fieldset className="methods">
                <legend>Cara bayar</legend>
                <label><input type="radio" name="payment" checked={method === 'qris'} onChange={() => setMethod('qris')} />QRIS sekarang</label>
                <label><input type="radio" name="payment" checked={method === 'venue'} onChange={() => setMethod('venue')} />Di tempat</label>
              </fieldset>
            )}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={sending}>
              {sending ? 'Memesan…' : `Pesan lapangan, ${rupiah(bookingTotal(date, selection.startHour, selection.endHour))}`}
            </button>
            <p className="hint">{online && method === 'qris' ? `Jam ini ditahan ${QRIS_MINUTES} menit sampai kamu selesai membayar.` : 'Bayar di kasir saat datang.'}</p>
          </form>
        ) : (
          <>
            {error && <p className="error" role="alert">{error}</p>}
            <p className="hint">Belum ada jam yang dipilih.</p>
          </>
        )}
        <nav className="foot-links"><Link to="/booking">Cek atau batalkan booking</Link><Link to="/kasir">Masuk kasir</Link></nav>
      </section>

      {selection && court && (
        <button type="button" className="jump" onClick={() => {
          formRef.current?.scrollIntoView({ block: 'start' });
          formRef.current?.querySelector('input')?.focus({ preventScroll: true });
        }}>
          <span>{court.name}, {range(selection.startHour, selection.endHour)}</span>
          <b>Lanjut, {rupiah(bookingTotal(date, selection.startHour, selection.endHour))}</b>
        </button>
      )}
    </div>
  );
}

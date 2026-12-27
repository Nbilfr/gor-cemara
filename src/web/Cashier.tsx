import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { DaySummary, PaymentMethod, Product, RefundDue, SaleReceipt, StaffBooking } from '../shared/domain.ts';
import { api, ApiError, messageOf } from './api.ts';
import { fullDate, range, rupiah, venueToday } from './format.ts';
import { StaffGate, type StaffSession } from './StaffGate.tsx';

export const Cashier = () => <StaffGate title="Kasir GOR Cemara">{(session) => <Desk {...session} />}</StaffGate>;

const REFRESH_MS = 30_000; // pembayaran QRIS masuk tanpa campur tangan kasir

interface DeskData { bookings: StaffBooking[]; products: Product[]; summary: DaySummary; refunds: RefundDue[] }

function Desk({ user, onExpired, onLogout }: StaffSession) {
  const [data, setData] = useState<DeskData | null>(null);
  const [bookingId, setBookingId] = useState<number | null>(null);
  const [cart, setCart] = useState<Record<number, number>>({});
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [cash, setCash] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<SaleReceipt | null>(null);
  const date = venueToday();

  const fail = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onExpired();
    else setError(messageOf(err));
  }, [onExpired]);

  const load = useCallback(async () => {
    try {
      // Daftar booking membereskan QRIS yang lewat waktu, jadi dibaca lebih dulu dari angka lainnya.
      const bookings = await api<StaffBooking[]>(`/staff/bookings?date=${date}`);
      const [products, summary, refunds] = await Promise.all([
        api<Product[]>('/staff/products'),
        api<DaySummary>(`/staff/summary?date=${date}`),
        api<RefundDue[]>('/staff/refunds'),
      ]);
      setData({ bookings, products, summary, refunds });
    } catch (err) { fail(err); }
  }, [date, fail]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  if (!data) return (
    <main className="gate">
      {error ? <><p className="error" role="alert">{error}</p><button className="primary" type="button" onClick={() => { setError(''); void load(); }}>Muat ulang</button></> : <p>Memuat kasir…</p>}
    </main>
  );

  const booking = data.bookings.find((b) => b.id === bookingId && b.status === 'booked');
  const lines = data.products.filter((p) => cart[p.id]).map((p) => ({ ...p, quantity: cart[p.id]! }));
  const total = (booking?.total ?? 0) + lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
  const received = Number(cash.replace(/\D/g, ''));
  const ready = total > 0 && (method === 'qris' || received >= total);

  // Isi nota berubah berarti transaksi baru, jadi kunci idempotensinya ikut baru.
  function edit(change: () => void) {
    change(); setRequestId(crypto.randomUUID()); setReceipt(null); setError('');
  }
  const setQuantity = (p: Product, quantity: number) =>
    edit(() => setCart((c) => ({ ...c, [p.id]: Math.max(0, Math.min(quantity, p.stock, 99)) })));

  async function pay(event: FormEvent) {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true); setError('');
    try {
      const sale = await api<SaleReceipt>('/staff/sales', {
        method: 'POST',
        body: {
          requestId, method, received: method === 'cash' ? received : 0,
          items: lines.map((l) => ({ productId: l.id, quantity: l.quantity })),
          ...(booking ? { bookingId: booking.id } : {}),
        },
      });
      edit(() => { setCart({}); setBookingId(null); setCash(''); });
      setReceipt(sale);
      await load();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }

  async function cancel(b: StaffBooking) {
    if (!confirm(`Batalkan booking ${b.customerName}, ${b.courtName} ${range(b.startHour, b.endHour)}?`)) return;
    setError('');
    try {
      await api(`/staff/bookings/${b.id}/cancel`, { method: 'POST' });
      if (bookingId === b.id) edit(() => setBookingId(null));
      await load();
    } catch (err) { fail(err); }
  }

  async function markRefunded(r: RefundDue) {
    if (!confirm(`Uang ${rupiah(r.amount)} sudah dikembalikan ke ${r.customerName}?`)) return;
    setError('');
    try { await api(`/staff/refunds/${r.orderId}`, { method: 'POST' }); await load(); } catch (err) { fail(err); }
  }

  async function logout() {
    try { await api('/session', { method: 'DELETE' }); onLogout(); } catch (err) { fail(err); }
  }

  return (
    <div className="desk">
      <header className="desk-head">
        <div><p className="brand">GOR Cemara</p><h1>{fullDate(date)}</h1></div>
        <dl>
          <div><dt>Uang masuk</dt><dd>{rupiah(data.summary.revenue)}</dd></div>
          <div><dt>Transaksi</dt><dd>{data.summary.transactions}</dd></div>
          <div><dt>Jam terpesan</dt><dd>{data.summary.courtHours}</dd></div>
        </dl>
        <nav><Link to="/">Jadwal</Link><Link to="/laporan">Laporan</Link><button type="button" onClick={() => void logout()}>Keluar ({user})</button></nav>
      </header>

      <main className="desk-lists">
        {data.refunds.length > 0 && (
          <section className="refunds">
            <h2>Perlu dikembalikan</h2>
            <p>Uangnya masuk setelah waktu bayar habis, dan jamnya sudah diambil orang lain atau sudah lewat. Kembalikan lewat dasbor Midtrans atau transfer, lalu tandai di sini.</p>
            <ul className="rows">
              {data.refunds.map((r) => (
                <li key={r.orderId}>
                  <span className="time">{rupiah(r.amount)}</span>
                  <span className="who"><b>{r.customerName}, {r.phone}</b><small>Kode {r.code}, ID Midtrans {r.transactionId}</small></span>
                  <span className="actions"><button type="button" onClick={() => void markRefunded(r)}>Sudah dikembalikan</button></span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <section>
          <h2>Booking hari ini</h2>
          {data.bookings.length === 0 && <p className="hint">Belum ada booking hari ini.</p>}
          <ul className="rows">
            {data.bookings.map((b) => (
              <li key={b.id} className={b.id === booking?.id ? 'picked' : ''}>
                <span className="time">{range(b.startHour, b.endHour)}</span>
                <span className="who"><b>{b.customerName}</b><small>{b.courtName}, kode {b.code}</small></span>
                {b.status === 'paid' ? <span className="paid">Lunas</span> : b.status === 'held' ? (
                  <span className="actions"><button type="button" className="quiet" onClick={() => void cancel(b)}>Batalkan</button><span className="held">Menunggu QRIS</span></span>
                ) : (
                  <span className="actions">
                    <button type="button" className="quiet" onClick={() => void cancel(b)}>Batalkan</button>
                    <button type="button" aria-pressed={b.id === booking?.id} onClick={() => edit(() => setBookingId(b.id === booking?.id ? null : b.id))}>
                      {b.id === booking?.id ? 'Lepas' : 'Bayar'}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <h2>Barang</h2>
          {data.products.length === 0 && <p className="hint">Belum ada barang. Isi barang pertamamu di bawah.</p>}
          <ul className="goods">
            {data.products.map((p) => {
              const left = p.stock - (cart[p.id] ?? 0);
              return (
                <li key={p.id}>
                  <button type="button" disabled={left <= 0} onClick={() => setQuantity(p, (cart[p.id] ?? 0) + 1)}>
                    <b>{p.name}</b><span>{rupiah(p.price)}</span>
                    <small className={left <= 5 ? 'low' : ''}>{left > 0 ? `Sisa ${left}` : 'Habis'}</small>
                  </button>
                </li>
              );
            })}
          </ul>
          <ProductForm open={data.products.length === 0} onSaved={load} onFail={fail} />
        </section>
      </main>

      <form className="bill" onSubmit={pay}>
        <h2>Nota</h2>
        {receipt ? (
          <div className="done" role="status">
            <p>Pembayaran #{receipt.id} tercatat, {rupiah(receipt.total)}.</p>
            {receipt.method === 'cash' && <><p>Kembalian</p><strong>{rupiah(receipt.change)}</strong></>}
          </div>
        ) : total === 0 ? <p className="hint">Pilih booking atau barang untuk mulai.</p> : (
          <ul className="lines">
            {booking && <li><span>{booking.courtName}, {range(booking.startHour, booking.endHour)}<small>{booking.customerName}</small></span><b>{rupiah(booking.total)}</b></li>}
            {lines.map((l) => (
              <li key={l.id}>
                <span>{l.name}</span>
                <span className="stepper">
                  <button type="button" aria-label={`Kurangi ${l.name}`} onClick={() => setQuantity(l, l.quantity - 1)}>−</button>
                  {l.quantity}
                  <button type="button" aria-label={`Tambah ${l.name}`} disabled={l.quantity >= l.stock} onClick={() => setQuantity(l, l.quantity + 1)}>+</button>
                </span>
                <b>{rupiah(l.price * l.quantity)}</b>
              </li>
            ))}
          </ul>
        )}
        <div className="total"><span>Total</span><strong>{rupiah(total)}</strong></div>
        <fieldset>
          <legend>Cara bayar</legend>
          {(['cash', 'qris'] as const).map((m) => (
            <label key={m}><input type="radio" name="method" checked={method === m} onChange={() => edit(() => setMethod(m))} />{m === 'cash' ? 'Tunai' : 'QRIS'}</label>
          ))}
        </fieldset>
        {method === 'cash' ? (
          <label>Uang diterima
            <input inputMode="numeric" placeholder="0" value={received ? rupiah(received) : ''} onChange={(e) => { const value = e.target.value; edit(() => setCash(value)); }} />
          </label>
        ) : <p className="hint">Pastikan dana sudah masuk sebelum mencatat.</p>}
        {method === 'cash' && total > 0 && received >= total && <p className="change">Kembalian <b>{rupiah(received - total)}</b></p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={!ready || busy}>{busy ? 'Mencatat…' : 'Catat pembayaran'}</button>
      </form>
    </div>
  );
}

function ProductForm({ open, onSaved, onFail }: { open: boolean; onSaved: () => Promise<void>; onFail: (err: unknown) => void }) {
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form);
    setBusy(true);
    try {
      await api('/staff/products', { method: 'POST', body: { name: data.get('name'), price: Number(data.get('price')), stock: Number(data.get('stock')) } });
      form.reset();
      await onSaved();
    } catch (err) { onFail(err); } finally { setBusy(false); }
  }
  return (
    <details className="stock" open={open || undefined}>
      <summary>Tambah atau ubah barang</summary>
      <form onSubmit={submit}>
        <label>Nama barang<input name="name" required minLength={2} maxLength={40} autoComplete="off" /></label>
        <label>Harga (Rp)<input name="price" type="number" required min={0} max={10_000_000} step={1} /></label>
        <label>Stok<input name="stock" type="number" required min={0} max={100_000} step={1} /></label>
        <button className="primary" disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan'}</button>
      </form>
      <p className="hint">Nama yang sudah ada akan diperbarui harga dan stoknya.</p>
    </details>
  );
}

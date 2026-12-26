import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, messageOf } from './api.ts';

export interface StaffSession { user: string; onExpired: () => void; onLogout: () => void }

export function StaffGate({ title, children }: { title: string; children: (session: StaffSession) => ReactNode }) {
  const [user, setUser] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    document.title = title;
    api<{ username: string | null }>('/session')
      .then((s) => setUser(s.username))
      .catch((err) => { setUser(null); setError(messageOf(err)); });
    return () => { document.title = 'GOR Cemara: pesan lapangan'; };
  }, [title]);
  if (user === undefined) return <main className="gate"><p>Memuat…</p></main>;
  if (user === null) return <Login initialError={error} onDone={setUser} />;
  return children({
    user,
    onExpired: () => { setError('Sesi habis. Masuk lagi.'); setUser(null); },
    onLogout: () => { setError(''); setUser(null); },
  });
}

function Login({ initialError, onDone }: { initialError: string; onDone: (user: string) => void }) {
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true); setError('');
    try {
      onDone((await api<{ username: string }>('/session', { method: 'POST', body })).username);
    } catch (err) {
      setError(messageOf(err)); setBusy(false);
    }
  }
  return (
    <main className="gate">
      <p className="brand">GOR Cemara</p>
      <h1>Buka kasir</h1>
      <form onSubmit={submit}>
        <label>Username<input name="username" required autoComplete="username" /></label>
        <label>Password<input name="password" type="password" required autoComplete="current-password" /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Memeriksa…' : 'Masuk'}</button>
      </form>
      <Link to="/">Kembali ke jadwal</Link>
    </main>
  );
}

import '@fontsource-variable/anybody/standard.css';
import '@fontsource-variable/schibsted-grotesk';
import './style.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { Booking } from './Booking.tsx';
import { Cashier } from './Cashier.tsx';
import { MyBooking } from './MyBooking.tsx';
import { Payment } from './Payment.tsx';
import { OwnerReport } from './OwnerReport.tsx';

function NotFound() {
  return <main className="gate"><h1>Bola keluar.</h1><p>Halaman ini tidak ada. <Link to="/">Lihat jadwal lapangan</Link></p></main>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Booking />} />
        <Route path="/bayar/:orderId" element={<Payment />} />
        <Route path="/kasir" element={<Cashier />} />
        <Route path="/booking" element={<MyBooking />} />
        <Route path="/laporan" element={<OwnerReport />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
);

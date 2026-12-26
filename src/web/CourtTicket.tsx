import type { BookingReceipt } from '../shared/domain.ts';
import { fullDate, range } from './format.ts';

/** Kode booking di atas denah lapangan ganda 13,4 x 6,1 m, digambar sesuai skala. */
export function CourtTicket({ booking, cancelled = false }: { booking: BookingReceipt; cancelled?: boolean }) {
  return (
    <div className={`court-ticket${cancelled ? ' void' : ''}`}>
      <svg viewBox="-0.75 -0.75 14.9 8.45" preserveAspectRatio="none" aria-hidden="true">
        <g fill="none" stroke="#f7faf8" strokeWidth="0.07" transform="translate(0 .42)">
          <path d="M0 0h13.4v6.1H0zM0 .46h13.4M0 5.64h13.4M.76 0v6.1M12.64 0v6.1M4.72 0v6.1M8.68 0v6.1M0 3.05h4.72M8.68 3.05h4.72" />
          <path d="M6.7-.3v6.7" strokeWidth="0.12" strokeDasharray="0.16 0.1" />
        </g>
      </svg>
      <div><strong className="code">{booking.code}</strong></div>
      <div><p>{booking.courtName}, {range(booking.startHour, booking.endHour)}<br />{fullDate(booking.date)}</p></div>
    </div>
  );
}

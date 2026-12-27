import {
  CLOSE_HOUR, EVENING_HOUR, hourlyRate, isBusy, isWeekend, OPEN_HOUR, type Schedule, type Selection,
} from '../shared/domain.ts';
import { clock, range, thousands } from './format.ts';

const HOURS = Array.from({ length: CLOSE_HOUR - OPEN_HOUR }, (_, i) => OPEN_HOUR + i);

interface Props { schedule: Schedule; selection: Selection | null; onPick: (courtId: number, hour: number) => void }

export function Board({ schedule, selection, onPick }: Props) {
  const { courts, busy, date, today, currentHour } = schedule;
  const split = !isWeekend(date);
  // Baris 1 kepala kolom; net menyisipkan satu baris tepat sebelum tarif malam.
  const row = (hour: number) => hour - OPEN_HOUR + 2 + (split && hour >= EVENING_HOUR ? 1 : 0);
  const passed = (hour: number) => date < today || (date === today && hour <= currentHour);

  const edge = (i: number) => `${i === 0 ? ' first' : ''}${i === courts.length - 1 ? ' last' : ''}`;

  return (
    <div className="board" style={{ '--courts': courts.length } as React.CSSProperties}>
      {courts.map((c, i) => (
        <div key={c.id} className="court-name" style={{ gridColumn: i + 2, gridRow: 1 }}>
          <span className="sr">{c.name}</span><b aria-hidden="true">{c.id}</b>
        </div>
      ))}
      {HOURS.map((h) => <div key={h} className={`hour${split && h === EVENING_HOUR ? ' after-net' : ''}`} style={{ gridRow: row(h) }}>{clock(h)}</div>)}
      {split && (
        <div className="net" style={{ gridRow: row(EVENING_HOUR) - 1 }}>
          <span>Mulai {clock(EVENING_HOUR)} tarif malam</span>
        </div>
      )}
      {courts.flatMap((c, i) => HOURS.filter((h) => !isBusy(busy, c.id, h)).map((h) => {
        const chosen = selection?.courtId === c.id && h >= selection.startHour && h < selection.endHour;
        const gone = passed(h);
        return (
          <button
            key={`${c.id}-${h}`} type="button" disabled={gone} aria-pressed={chosen}
            className={`slot${edge(i)}${chosen ? ' chosen' : ''}`} style={{ gridColumn: i + 2, gridRow: row(h) }}
            aria-label={`${c.name}, ${range(h, h + 1)}, ${gone ? 'sudah lewat' : `Rp${hourlyRate(date, h)}`}`}
            onClick={() => onPick(c.id, h)}
          >
            {gone ? 'Lewat' : thousands(hourlyRate(date, h))}
          </button>
        );
      }))}
      {busy.map((b) => (
        <div
          key={`${b.courtId}-${b.startHour}`} className={`taken${edge(courts.findIndex((c) => c.id === b.courtId))}`}
          style={{
            gridColumn: courts.findIndex((c) => c.id === b.courtId) + 2,
            gridRow: `${row(b.startHour)} / ${row(b.endHour - 1) + 1}`,
          }}
        >
          <span className="sr">{range(b.startHour, b.endHour)} </span>Terisi
        </div>
      ))}
    </div>
  );
}

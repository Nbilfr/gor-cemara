import assert from 'node:assert/strict';
import { test } from 'node:test';
import { venueTime } from '../src/server/clock.ts';
import { addDays, bookingTotal, nextSelection } from '../src/shared/domain.ts';

test('tarif berubah jam 17 di hari kerja dan rata di akhir pekan', () => {
  assert.equal(bookingTotal('2027-01-06', 16, 18), 115_000);
  assert.equal(bookingTotal('2027-01-09', 8, 10), 140_000);
});

test('tanggal melewati akhir tahun', () => assert.equal(addDays('2026-12-31', 1), '2027-01-01'));

test('hari berganti menurut waktu Jakarta', () =>
  assert.deepEqual(venueTime(new Date('2027-01-05T17:30:00Z')), { today: '2027-01-06', currentHour: 0 }));

test('memilih slot: perpanjang, batas durasi, pendekkan, batal', () => {
  const one = nextSelection(null, 1, 10);
  assert.deepEqual(one, { courtId: 1, startHour: 10, endHour: 11 });
  const three = nextSelection(nextSelection(one, 1, 11), 1, 9);
  assert.deepEqual(three, { courtId: 1, startHour: 9, endHour: 12 });
  assert.deepEqual(nextSelection(three, 1, 12), { courtId: 1, startHour: 12, endHour: 13 });
  assert.deepEqual(nextSelection(three, 1, 9), { courtId: 1, startHour: 10, endHour: 12 });
  assert.equal(nextSelection(one, 1, 10), null);
  assert.deepEqual(nextSelection(one, 2, 11), { courtId: 2, startHour: 11, endHour: 12 });
});

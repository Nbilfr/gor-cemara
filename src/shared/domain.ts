export const OPEN_HOUR = 7;
export const CLOSE_HOUR = 23;
export const EVENING_HOUR = 17;
export const MAX_HOURS = 3;
export const BOOKING_WINDOW_DAYS = 14;
/** Pemain boleh membatalkan sendiri paling lambat sekian jam sebelum main. */
export const CANCEL_NOTICE_HOURS = 3;

/** Lama QR berlaku, sekaligus lama jam ditahan untuk pembayar. */
export const QRIS_MINUTES = 15;

const DAY_RATE = 45_000;
const PEAK_RATE = 70_000;

export interface Court { id: number; name: string }
export interface BusySlot { courtId: number; startHour: number; endHour: number }
export interface Schedule { date: string; today: string; currentHour: number; courts: Court[]; busy: BusySlot[]; online: PaymentMode }
export interface BookingReceipt {
  code: string; courtName: string; date: string; startHour: number; endHour: number; total: number;
}
/** Mode akun Midtrans yang terpasang; 'off' berarti hanya bayar di tempat. */
export type PaymentMode = 'off' | 'sandbox' | 'production';
export interface NewPayment { orderId: string; expiresAt: string }
export interface PaymentView {
  orderId: string; mode: PaymentMode; status: 'pending' | 'settled' | 'expired' | 'refund_due' | 'refunded';
  qrUrl: string | null; expiresAt: string; secondsLeft: number; booking: BookingReceipt;
}
export interface RefundDue { orderId: string; amount: number; transactionId: string; code: string; customerName: string; phone: string; date: string }
export type BookingStatus = 'held' | 'booked' | 'paid' | 'cancelled';
export interface StaffBooking extends BookingReceipt {
  id: number; customerName: string; phone: string; status: BookingStatus;
}
export interface Product { id: number; name: string; price: number; stock: number }
export type PaymentMethod = 'cash' | 'qris';
export interface SaleReceipt { id: number; total: number; received: number; change: number; method: PaymentMethod }
export interface DaySummary { revenue: number; transactions: number; courtHours: number }
export interface OwnBooking extends BookingReceipt { status: BookingStatus; cancellable: boolean; orderId: string | null }
export interface Report {
  from: string; to: string; previousRevenue: number;
  daily: { date: string; court: number; goods: number }[];
  hours: { hour: number; occupancy: number }[];
  topProducts: { name: string; quantity: number; revenue: number }[];
}
export interface Selection { courtId: number; startHour: number; endHour: number }

/** Tanggal selalu 'YYYY-MM-DD' di zona waktu GOR; dihitung sebagai UTC agar tidak bergeser. */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

export function hourlyRate(date: string, hour: number): number {
  return isWeekend(date) || hour >= EVENING_HOUR ? PEAK_RATE : DAY_RATE;
}

export function bookingTotal(date: string, startHour: number, endHour: number): number {
  let total = 0;
  for (let h = startHour; h < endHour; h++) total += hourlyRate(date, h);
  return total;
}

export function isBusy(busy: BusySlot[], courtId: number, hour: number): boolean {
  return busy.some((b) => b.courtId === courtId && hour >= b.startHour && hour < b.endHour);
}

/** Klik di sebelah pilihan memperpanjang, klik di ujung memendekkan, selain itu mulai baru. */
export function nextSelection(current: Selection | null, courtId: number, hour: number): Selection | null {
  const fresh = { courtId, startHour: hour, endHour: hour + 1 };
  if (!current || current.courtId !== courtId) return fresh;
  const { startHour, endHour } = current;
  if (hour >= startHour && hour < endHour) {
    if (endHour - startHour === 1) return null;
    if (hour === startHour) return { ...current, startHour: startHour + 1 };
    if (hour === endHour - 1) return { ...current, endHour: endHour - 1 };
    return fresh;
  }
  if (endHour - startHour < MAX_HOURS) {
    if (hour === endHour) return { ...current, endHour: endHour + 1 };
    if (hour === startHour - 1) return { ...current, startHour: hour };
  }
  return fresh;
}

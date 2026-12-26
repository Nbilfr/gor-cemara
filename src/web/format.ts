const number = new Intl.NumberFormat('id-ID');
export const rupiah = (n: number) => `Rp${number.format(n)}`;
export const thousands = (n: number) => `${n / 1000}rb`;
export const clock = (h: number) => `${String(h).padStart(2, '0')}.00`;
export const range = (start: number, end: number) => `${clock(start)}\u2013${clock(end)}`;

const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const longDate = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('id-ID', { weekday: 'short', timeZone: 'UTC' });
export const fullDate = (date: string) => longDate.format(utc(date));
export const dayName = (date: string) => shortDay.format(utc(date));
export const dayNumber = (date: string) => utc(date).getUTCDate();

const venueDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' });
export const venueToday = () => venueDay.format(new Date());

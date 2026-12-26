const jakarta = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
});

export function venueTime(now: Date): { today: string; currentHour: number } {
  const parts = Object.fromEntries(jakarta.formatToParts(now).map((p) => [p.type, p.value]));
  return { today: `${parts.year}-${parts.month}-${parts.day}`, currentHour: Number(parts.hour) };
}

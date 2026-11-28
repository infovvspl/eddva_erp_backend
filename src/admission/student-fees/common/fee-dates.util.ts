/**
 * Fee due dates and payment dates are calendar dates (`@db.Date`), so "today"
 * has to be the school's today, not the server's UTC day — otherwise a fee due
 * today would flip to overdue at 18:30 the evening before in India.
 */
export const FEE_TIMEZONE = process.env.FEE_TIMEZONE || 'Asia/Kolkata';

/** The school's current calendar date as a UTC-midnight Date (what a `@db.Date` column holds). */
export function feeToday(now: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: FEE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now); // YYYY-MM-DD
  return new Date(`${parts}T00:00:00.000Z`);
}

/** Parses a YYYY-MM-DD (or full ISO) string into a UTC-midnight Date. */
export function parseDateOnly(value: string): Date {
  return new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

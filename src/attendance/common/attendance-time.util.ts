import { BadRequestException } from '@nestjs/common';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** A punch this close to the previous one is treated as a duplicate (double scan), not a check-out. */
export const MIN_PUNCH_GAP_MINUTES = 5;

/** Parses 'YYYY-MM-DD' to a UTC-midnight Date (what Prisma stores in a @db.Date column). */
export function toDateOnly(value: string | Date): Date {
  if (value instanceof Date) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(value)) {
    throw new BadRequestException(`Invalid date "${value}" — expected YYYY-MM-DD`);
  }
  const d = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`Invalid date "${value}"`);
  return d;
}

export function ymd(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

export function daysBetweenInclusive(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY) + 1;
}

export function eachDay(from: Date, to: Date): Date[] {
  const out: Date[] = [];
  for (let d = from; d.getTime() <= to.getTime(); d = addDays(d, 1)) out.push(d);
  return out;
}

/** First and last calendar day of a month (month is 1-12). */
export function monthRange(year: number, month: number): { from: Date; to: Date } {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new BadRequestException('year must be between 2000 and 2100');
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new BadRequestException('month must be between 1 and 12');
  }
  return {
    from: new Date(Date.UTC(year, month - 1, 1)),
    to: new Date(Date.UTC(year, month, 0)),
  };
}

/** The nth occurrence of this weekday within its month (1-5), e.g. the 2nd Saturday → 2. */
export function weekOfMonth(date: Date): number {
  return Math.ceil(date.getUTCDate() / 7);
}

export function hhmmToMinutes(value: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!m) throw new BadRequestException(`Invalid time "${value}" — expected HH:mm`);
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) throw new BadRequestException(`Invalid time "${value}"`);
  return h * 60 + min;
}

export const HHMM_PATTERN = /^([01]?\d|2[0-3]):[0-5]\d$/;

/** Local calendar date + minutes-since-midnight of an instant in an IANA timezone. */
export function localParts(instant: Date, timeZone: string): { date: string; minutes: number } {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instant);
  } catch {
    throw new BadRequestException(`Unknown timezone "${timeZone}"`);
  }
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
  };
}

/**
 * The instant at which the wall clock in `timeZone` reads `date` + `hhmm`.
 * Solved by correcting a UTC guess with the zone's offset at that moment
 * (two passes cover DST edges).
 */
export function localToInstant(date: string, hhmm: string, timeZone: string): Date {
  const minutes = hhmmToMinutes(hhmm);
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  const wanted = Date.UTC(y, m - 1, d, 0, minutes);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), timeZone);
    const shown = Date.parse(`${p.date}T00:00:00Z`) + p.minutes * 60000;
    guess += wanted - shown;
  }
  return new Date(guess);
}

export function isValidTimezone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export interface DayRule {
  /** 'HH:mm' scheduled start / end. End <= start means an overnight shift. */
  start: string;
  end: string;
  lateGraceMinutes: number;
  earlyGraceMinutes: number;
  /** Worked ≥ this → present. */
  fullDayMinMinutes: number;
  /** Worked ≥ this (but < full) → half day; below → absent. */
  halfDayMinMinutes: number;
  /** Time past the scheduled end counts as overtime once it reaches this many minutes. Omit for no overtime. */
  overtimeAfterMinutes?: number;
}

export interface DayOutcome {
  status: 'present' | 'half_day' | 'absent';
  late_minutes: number;
  early_departure_minutes: number;
  worked_minutes: number | null;
  overtime_minutes: number;
}

/**
 * Turns a day's first/last punch into a status plus late / early-departure /
 * overtime minutes. Single source of truth for both students and employees so
 * biometric, QR and manual check-in/out all follow the same rule.
 *
 * With only a check-in the person is `present` (provisional — a later check-out
 * can downgrade it to half-day/absent if too little time was worked).
 */
export function evaluateDay(
  checkIn: Date,
  checkOut: Date | null,
  rule: DayRule,
  timeZone: string,
): DayOutcome {
  const inLocal = localParts(checkIn, timeZone);
  const start = hhmmToMinutes(rule.start);
  const overnight = hhmmToMinutes(rule.end) <= start;
  const end = hhmmToMinutes(rule.end) + (overnight ? 1440 : 0);

  const late =
    inLocal.minutes > start + rule.lateGraceMinutes ? inLocal.minutes - start : 0;

  if (!checkOut) {
    return {
      status: 'present',
      late_minutes: late,
      early_departure_minutes: 0,
      worked_minutes: null,
      overtime_minutes: 0,
    };
  }

  const outLocal = localParts(checkOut, timeZone);
  const dayOffset = Math.round(
    (Date.parse(`${outLocal.date}T00:00:00Z`) - Date.parse(`${inLocal.date}T00:00:00Z`)) / MS_PER_DAY,
  );
  const outMinutes = outLocal.minutes + dayOffset * 1440;

  const worked = Math.max(0, Math.round((checkOut.getTime() - checkIn.getTime()) / 60000));
  const early = outMinutes < end - rule.earlyGraceMinutes ? end - outMinutes : 0;
  const overtime =
    rule.overtimeAfterMinutes !== undefined && outMinutes - end >= rule.overtimeAfterMinutes
      ? outMinutes - end
      : 0;

  const status: DayOutcome['status'] =
    worked >= rule.fullDayMinMinutes
      ? 'present'
      : worked >= rule.halfDayMinMinutes
        ? 'half_day'
        : 'absent';

  return {
    status,
    late_minutes: late,
    early_departure_minutes: early,
    worked_minutes: worked,
    overtime_minutes: overtime,
  };
}

/** Attendance % where approved leave is excused (excluded from the denominator). */
export function attendancePercentage(counts: {
  present: number;
  half_day: number;
  absent: number;
}): number | null {
  const held = counts.present + counts.half_day + counts.absent;
  if (held === 0) return null;
  return Math.round(((counts.present + counts.half_day * 0.5) / held) * 10000) / 100;
}

/**
 * Calendar helpers that work in the institute's time zone. "Today", "this month" and
 * "overdue" must mean the same thing to every salesperson, whatever the server's clock says.
 */

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    dtfCache.set(tz, f);
  }
  return f;
}

/** Is this a time zone Intl knows? */
export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/** Minutes the zone is ahead of UTC at the given instant. */
export function tzOffsetMinutes(instant: Date, tz: string): number {
  const p: Record<string, number> = {};
  for (const part of formatter(tz).formatToParts(instant)) {
    if (part.type !== 'literal') p[part.type] = Number(part.value);
  }
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return Math.round(
    (asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000,
  );
}

/** `YYYY-MM-DD` of the instant as seen in the zone. */
export function localYmd(instant: Date, tz: string): string {
  const off = tzOffsetMinutes(instant, tz);
  return new Date(instant.getTime() + off * 60000).toISOString().slice(0, 10);
}

export function isYmd(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The UTC instant at which local midnight of `ymd` happens in the zone. */
export function localDayStart(ymd: string, tz: string): Date {
  const [y, m, d] = ymd.split('-').map(Number);
  const naive = Date.UTC(y, m - 1, d);
  const first = naive - tzOffsetMinutes(new Date(naive), tz) * 60000;
  return new Date(naive - tzOffsetMinutes(new Date(first), tz) * 60000);
}

/** `[start, end)` instants covering one local calendar day. */
export function dayRange(ymd: string, tz: string): { start: Date; end: Date } {
  return {
    start: localDayStart(ymd, tz),
    end: localDayStart(addDaysYmd(ymd, 1), tz),
  };
}

/** `[start, end)` instants covering `from..to` inclusive (local dates). */
export function spanRange(
  fromYmd: string,
  toYmd: string,
  tz: string,
): { start: Date; end: Date } {
  return {
    start: localDayStart(fromYmd, tz),
    end: localDayStart(addDaysYmd(toYmd, 1), tz),
  };
}

export function monthYmdBounds(
  year: number,
  month: number,
): { from: string; to: string } {
  const mm = String(month).padStart(2, '0');
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(last).padStart(2, '0')}`,
  };
}

export function monthRange(
  year: number,
  month: number,
  tz: string,
): { start: Date; end: Date; from: string; to: string } {
  const b = monthYmdBounds(year, month);
  return { ...spanRange(b.from, b.to, tz), ...b };
}

export function yearRange(
  year: number,
  tz: string,
): { start: Date; end: Date; from: string; to: string } {
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  return { ...spanRange(from, to, tz), from, to };
}

/** A `@db.Date` column value for a `YYYY-MM-DD` string. */
export const dateOnly = (ymd: string): Date => new Date(`${ymd}T00:00:00Z`);

export const ymdOf = (d: Date | null | undefined): string | null =>
  d ? d.toISOString().slice(0, 10) : null;

/** The `YYYY-MM` months touched by `from..to`, oldest first. */
export function monthsBetween(
  fromYmd: string,
  toYmd: string,
): Array<{ year: number; month: number }> {
  const out: Array<{ year: number; month: number }> = [];
  let y = Number(fromYmd.slice(0, 4));
  let m = Number(fromYmd.slice(5, 7));
  const ey = Number(toYmd.slice(0, 4));
  const em = Number(toYmd.slice(5, 7));
  while (y < ey || (y === ey && m <= em)) {
    out.push({ year: y, month: m });
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (out.length > 600) break;
  }
  return out;
}

import {
  achievementPct,
  computeCommission,
  escalationLevelFor,
  isPlausiblePhone,
  normEmail,
  normPhone,
  remindAtFor,
  slabLines,
  slabProblem,
  type CommissionPlanLike,
  type Slab,
} from './crm-logic';
import {
  addDaysYmd,
  dayRange,
  isYmd,
  localDayStart,
  localYmd,
  monthRange,
  monthsBetween,
} from './crm-time.util';

const flat = (
  percent: number,
  extra: Partial<CommissionPlanLike> = {},
): CommissionPlanLike => ({
  mode: 'flat',
  flat_percent: percent,
  slabs: [],
  min_achievement_pct: 0,
  bonus_threshold_pct: null,
  bonus_percent: 0,
  ...extra,
});
const SLABS: Slab[] = [
  { upto: 100000, percent: 2 },
  { upto: 300000, percent: 3 },
  { upto: null, percent: 5 },
];
const slab = (extra: Partial<CommissionPlanLike> = {}): CommissionPlanLike => ({
  ...flat(0),
  mode: 'slab',
  slabs: SLABS,
  ...extra,
});

describe('duplicate keys', () => {
  it('reduces phone numbers to the last 10 digits', () => {
    expect(normPhone('+91 98765-43210')).toBe('9876543210');
    expect(normPhone('098765 43210')).toBe('9876543210');
    expect(normPhone('(987) 654 3210')).toBe('9876543210');
    expect(normPhone('9876543210')).toBe('9876543210');
  });
  it('keeps short local numbers whole and rejects fragments', () => {
    expect(normPhone('555-1234')).toBe('5551234');
    expect(normPhone('123')).toBeNull();
    expect(normPhone(null)).toBeNull();
    expect(normPhone('')).toBeNull();
  });
  it('lower-cases e-mail addresses', () => {
    expect(normEmail('  Asha@Example.COM ')).toBe('asha@example.com');
    expect(normEmail('   ')).toBeNull();
  });
  it('accepts only 7–15 digit phone numbers', () => {
    expect(isPlausiblePhone('+91 98765 43210')).toBe(true);
    expect(isPlausiblePhone('12345')).toBe(false);
    expect(isPlausiblePhone('1234567890123456')).toBe(false);
  });
});

describe('slab validation', () => {
  it('accepts ascending brackets that end open-ended', () => {
    expect(slabProblem(SLABS)).toBeNull();
    expect(slabProblem([{ upto: null, percent: 4 }])).toBeNull();
  });
  it('rejects empty, non-ascending, capped-last and out-of-range slabs', () => {
    expect(slabProblem([])).toMatch(/at least one/);
    expect(
      slabProblem([
        { upto: 200, percent: 1 },
        { upto: 100, percent: 2 },
        { upto: null, percent: 3 },
      ]),
    ).toMatch(/greater than the previous/);
    expect(
      slabProblem([
        { upto: 100, percent: 1 },
        { upto: 200, percent: 2 },
      ]),
    ).toMatch(/last slab/);
    expect(slabProblem([{ upto: null, percent: 101 }])).toMatch(
      /between 0 and 100/,
    );
    expect(
      slabProblem([
        { upto: 100, percent: 1 },
        { upto: 100, percent: 2 },
        { upto: null, percent: 3 },
      ]),
    ).toMatch(/greater than the previous/);
  });
});

describe('commission', () => {
  it('pays a flat percentage of the month’s revenue', () => {
    const r = computeCommission(200000, 0, flat(2.5));
    expect(r.commission_amount).toBe(5000);
    expect(r.total_amount).toBe(5000);
    expect(r.achievement_pct).toBeNull();
  });
  it('applies slabs marginally, each bracket at its own rate', () => {
    // 100k @2% + 200k @3% + 50k @5% = 2000 + 6000 + 2500
    const r = computeCommission(350000, 0, slab());
    expect(r.breakdown.map((l) => l.amount)).toEqual([2000, 6000, 2500]);
    expect(r.commission_amount).toBe(10500);
  });
  it('stops at the bracket the revenue reaches', () => {
    expect(slabLines(80000, SLABS)).toHaveLength(1);
    expect(computeCommission(80000, 0, slab()).commission_amount).toBe(1600);
    expect(computeCommission(100000, 0, slab()).commission_amount).toBe(2000);
    expect(computeCommission(100001, 0, slab()).commission_amount).toBe(
      2000.03,
    );
  });
  it('pays nothing with no sales', () => {
    const r = computeCommission(0, 50000, flat(5));
    expect(r.total_amount).toBe(0);
    expect(r.note).toMatch(/No sales/);
  });
  it('withholds commission below the minimum achievement', () => {
    const plan = flat(5, { min_achievement_pct: 80 });
    const low = computeCommission(70000, 100000, plan);
    expect(low.total_amount).toBe(0);
    expect(low.note).toMatch(/below the 80% minimum/);
    expect(computeCommission(80000, 100000, plan).commission_amount).toBe(4000);
    expect(computeCommission(70000, 0, plan).note).toMatch(/No target set/);
  });
  it('adds the target bonus at or above the threshold', () => {
    const plan = flat(2, { bonus_threshold_pct: 100, bonus_percent: 1 });
    const hit = computeCommission(100000, 100000, plan);
    expect(hit.commission_amount).toBe(2000);
    expect(hit.bonus_amount).toBe(1000);
    expect(hit.total_amount).toBe(3000);
    expect(hit.achievement_pct).toBe(100);
    expect(computeCommission(99999, 100000, plan).bonus_amount).toBe(0);
    expect(computeCommission(150000, 0, plan).bonus_amount).toBe(0);
  });
  it('computes achievement only against a real target', () => {
    expect(achievementPct(50, 200)).toBe(25);
    expect(achievementPct(250, 200)).toBe(125);
    expect(achievementPct(50, 0)).toBeNull();
  });
});

describe('follow-up timing', () => {
  const due = new Date('2026-11-20T10:00:00Z');
  const hours = (h: number) => new Date(due.getTime() + h * 3600000);
  it('escalates by how long the follow-up has been overdue', () => {
    expect(escalationLevelFor(due, hours(-1), 24, 72)).toBe(0);
    expect(escalationLevelFor(due, hours(23.9), 24, 72)).toBe(0);
    expect(escalationLevelFor(due, hours(24), 24, 72)).toBe(1);
    expect(escalationLevelFor(due, hours(71), 24, 72)).toBe(1);
    expect(escalationLevelFor(due, hours(72), 24, 72)).toBe(2);
    expect(escalationLevelFor(due, hours(500), 24, 72)).toBe(2);
  });
  it('schedules the reminder before the due time', () => {
    expect(remindAtFor(due, 30)?.toISOString()).toBe(
      '2026-11-20T09:30:00.000Z',
    );
    expect(remindAtFor(due, 0)?.toISOString()).toBe(due.toISOString());
    expect(remindAtFor(due, null)).toBeNull();
  });
});

describe('institute time zone', () => {
  it('turns an instant into the local calendar date', () => {
    // 20:00 UTC on the 24th is already 01:30 on the 25th in Kolkata.
    expect(localYmd(new Date('2026-11-24T20:00:00Z'), 'Asia/Kolkata')).toBe(
      '2026-11-25',
    );
    expect(localYmd(new Date('2026-11-24T18:29:59Z'), 'Asia/Kolkata')).toBe(
      '2026-11-24',
    );
    expect(localYmd(new Date('2026-11-24T18:30:00Z'), 'Asia/Kolkata')).toBe(
      '2026-11-25',
    );
    expect(localYmd(new Date('2026-11-25T03:00:00Z'), 'America/New_York')).toBe(
      '2026-11-24',
    );
  });
  it('finds local midnight as a UTC instant', () => {
    expect(localDayStart('2026-11-25', 'Asia/Kolkata').toISOString()).toBe(
      '2026-11-24T18:30:00.000Z',
    );
    expect(localDayStart('2026-11-25', 'UTC').toISOString()).toBe(
      '2026-11-25T00:00:00.000Z',
    );
    expect(localDayStart('2026-07-01', 'America/New_York').toISOString()).toBe(
      '2026-07-01T04:00:00.000Z',
    );
  });
  it('builds day and month windows that tile with no gap', () => {
    const d = dayRange('2026-11-25', 'Asia/Kolkata');
    expect(d.end.getTime() - d.start.getTime()).toBe(86400000);
    const m = monthRange(2026, 2, 'Asia/Kolkata');
    expect(m.from).toBe('2026-02-01');
    expect(m.to).toBe('2026-02-28');
    const next = monthRange(2026, 3, 'Asia/Kolkata');
    expect(m.end.getTime()).toBe(next.start.getTime());
    expect(monthRange(2028, 2, 'UTC').to).toBe('2028-02-29');
  });
  it('validates dates and walks months', () => {
    expect(isYmd('2026-02-29')).toBe(false);
    expect(isYmd('2028-02-29')).toBe(true);
    expect(isYmd('2026-13-01')).toBe(false);
    expect(addDaysYmd('2026-12-31', 1)).toBe('2027-01-01');
    expect(monthsBetween('2026-11-15', '2027-02-02')).toEqual([
      { year: 2026, month: 11 },
      { year: 2026, month: 12 },
      { year: 2027, month: 1 },
      { year: 2027, month: 2 },
    ]);
  });
});

describe('commission thresholds use the exact ratio', () => {
  it('does not round 79.999% up to a pass mark of 80%', () => {
    const plan = flat(5, { min_achievement_pct: 80 });
    expect(computeCommission(79999, 100000, plan).total_amount).toBe(0);
    expect(computeCommission(80000, 100000, plan).total_amount).toBe(4000);
  });
});

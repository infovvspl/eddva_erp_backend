import { planPunch } from './attendance-engine.service';
import {
  DayRule,
  attendancePercentage,
  evaluateDay,
  localParts,
  localToInstant,
  monthRange,
  weekOfMonth,
} from './attendance-time.util';

const IST = 'Asia/Kolkata';
/** An instant for "HH:mm IST on 2026-11-23". */
const ist = (hhmm: string, date = '2026-11-23') => new Date(`${date}T${hhmm}:00+05:30`);

const school: DayRule = {
  start: '09:00',
  end: '15:00',
  lateGraceMinutes: 15,
  earlyGraceMinutes: 15,
  fullDayMinMinutes: 300,
  halfDayMinMinutes: 150,
};
const office: DayRule = {
  start: '09:00',
  end: '17:00',
  lateGraceMinutes: 10,
  earlyGraceMinutes: 10,
  fullDayMinMinutes: 420,
  halfDayMinMinutes: 210,
  overtimeAfterMinutes: 30,
};

describe('localParts / localToInstant', () => {
  it('reads the wall clock in the institute timezone', () => {
    expect(localParts(new Date('2026-11-23T03:30:00Z'), IST)).toEqual({ date: '2026-11-23', minutes: 9 * 60 });
  });

  it('rolls the date over when UTC and local days differ', () => {
    // 20:00 UTC on the 22nd is 01:30 IST on the 23rd.
    expect(localParts(new Date('2026-11-22T20:00:00Z'), IST)).toEqual({ date: '2026-11-23', minutes: 90 });
  });

  it('round-trips a local time to an instant', () => {
    const d = localToInstant('2026-11-23', '09:40', IST);
    expect(d.toISOString()).toBe('2026-11-23T04:10:00.000Z');
    expect(localParts(d, IST)).toEqual({ date: '2026-11-23', minutes: 9 * 60 + 40 });
  });

  it('handles a zone behind UTC across the date line', () => {
    const d = localToInstant('2026-11-23', '23:30', 'America/New_York');
    expect(localParts(d, 'America/New_York')).toEqual({ date: '2026-11-23', minutes: 23 * 60 + 30 });
  });
});

describe('evaluateDay', () => {
  it('on-time full day is present with no late/early', () => {
    const o = evaluateDay(ist('08:55'), ist('15:05'), school, IST);
    expect(o).toMatchObject({ status: 'present', late_minutes: 0, early_departure_minutes: 0 });
  });

  it('counts lateness from the start time once the grace is exceeded', () => {
    expect(evaluateDay(ist('09:15'), ist('15:00'), school, IST).late_minutes).toBe(0); // exactly at grace
    expect(evaluateDay(ist('09:16'), ist('15:00'), school, IST).late_minutes).toBe(16);
    expect(evaluateDay(ist('09:40'), ist('15:00'), school, IST).late_minutes).toBe(40);
  });

  it('counts early departure once the grace is exceeded', () => {
    expect(evaluateDay(ist('09:00'), ist('14:45'), school, IST).early_departure_minutes).toBe(0);
    expect(evaluateDay(ist('09:00'), ist('14:30'), school, IST).early_departure_minutes).toBe(30);
  });

  it('classifies by minutes worked: present / half day / absent', () => {
    expect(evaluateDay(ist('09:00'), ist('14:00'), school, IST).status).toBe('present'); // 300
    expect(evaluateDay(ist('09:00'), ist('13:59'), school, IST).status).toBe('half_day'); // 299
    expect(evaluateDay(ist('09:00'), ist('11:30'), school, IST).status).toBe('half_day'); // 150
    expect(evaluateDay(ist('09:00'), ist('11:29'), school, IST).status).toBe('absent'); // 149
  });

  it('a check-in alone is provisionally present with no worked time', () => {
    const o = evaluateDay(ist('09:20'), null, school, IST);
    expect(o).toMatchObject({ status: 'present', late_minutes: 20, worked_minutes: null, early_departure_minutes: 0 });
  });

  it('overtime only counts once the threshold past shift end is reached', () => {
    expect(evaluateDay(ist('09:00'), ist('17:20'), office, IST).overtime_minutes).toBe(0);
    expect(evaluateDay(ist('09:00'), ist('17:30'), office, IST).overtime_minutes).toBe(30);
    expect(evaluateDay(ist('09:00'), ist('18:00'), office, IST).overtime_minutes).toBe(60);
  });

  it('students (no overtime rule) never accrue overtime', () => {
    expect(evaluateDay(ist('09:00'), ist('18:00'), school, IST).overtime_minutes).toBe(0);
  });

  it('handles an overnight shift (22:00 → 06:00)', () => {
    const night: DayRule = { ...office, start: '22:00', end: '06:00', fullDayMinMinutes: 420, halfDayMinMinutes: 210 };
    const o = evaluateDay(ist('22:05', '2026-11-23'), ist('06:10', '2026-11-24'), night, IST);
    expect(o.status).toBe('present');
    expect(o.late_minutes).toBe(0); // inside the 10-minute grace
    expect(o.early_departure_minutes).toBe(0);
    expect(o.overtime_minutes).toBe(0); // 10 min past end, below the 30-min threshold
    const early = evaluateDay(ist('22:00', '2026-11-23'), ist('04:00', '2026-11-24'), night, IST);
    expect(early.early_departure_minutes).toBe(120);
  });
});

describe('planPunch', () => {
  const t = (hhmm: string) => ist(hhmm);

  it('first punch is a check-in', () => {
    expect(planPunch(null, t('09:00'))).toMatchObject({ action: 'check_in', check_out: null });
    expect(planPunch({ check_in_at: null, check_out_at: null }, t('09:00')).action).toBe('check_in');
  });

  it('a later punch is the check-out', () => {
    const r = planPunch({ check_in_at: t('09:00'), check_out_at: null }, t('15:00'));
    expect(r.action).toBe('check_out');
    expect(r.check_out).toEqual(t('15:00'));
  });

  it('a punch within the duplicate window is ignored', () => {
    expect(planPunch({ check_in_at: t('09:00'), check_out_at: null }, t('09:03')).action).toBe('duplicate');
  });

  it('the last punch wins as check-out', () => {
    const r = planPunch({ check_in_at: t('09:00'), check_out_at: t('15:00') }, t('15:40'));
    expect(r.action).toBe('check_out');
    expect(r.check_out).toEqual(t('15:40'));
  });

  it('a punch between recorded in and out changes nothing', () => {
    expect(planPunch({ check_in_at: t('09:00'), check_out_at: t('15:00') }, t('12:00')).action).toBe('duplicate');
  });

  it('an out-of-order earlier punch becomes the check-in', () => {
    const r = planPunch({ check_in_at: t('09:30'), check_out_at: null }, t('08:50'));
    expect(r.action).toBe('check_in');
    expect(r.check_in).toEqual(t('08:50'));
    expect(r.check_out).toEqual(t('09:30'));
  });
});

describe('calendar + percentage helpers', () => {
  it('weekOfMonth counts the nth occurrence of a weekday', () => {
    expect(weekOfMonth(new Date('2026-11-07T00:00:00Z'))).toBe(1);
    expect(weekOfMonth(new Date('2026-11-14T00:00:00Z'))).toBe(2); // 2nd Saturday
    expect(weekOfMonth(new Date('2026-11-28T00:00:00Z'))).toBe(4); // 4th Saturday
    expect(weekOfMonth(new Date('2026-11-29T00:00:00Z'))).toBe(5);
  });

  it('monthRange covers the whole month, including leap February', () => {
    expect(monthRange(2028, 2).to.toISOString().slice(0, 10)).toBe('2028-02-29');
    expect(monthRange(2026, 12).from.toISOString().slice(0, 10)).toBe('2026-12-01');
    expect(() => monthRange(2026, 13)).toThrow();
  });

  it('attendance percentage excludes leave and weights half days', () => {
    expect(attendancePercentage({ present: 18, half_day: 2, absent: 2 })).toBe(86.36); // (18+1)/22
    expect(attendancePercentage({ present: 0, half_day: 0, absent: 0 })).toBeNull();
    expect(attendancePercentage({ present: 5, half_day: 0, absent: 0 })).toBe(100);
  });
});

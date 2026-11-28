import { BadRequestException, Injectable } from '@nestjs/common';
import {
  AttendanceDayStatus,
  AttendanceEmployee,
  AttendancePersonType,
  AttendanceSource,
  AttendanceStaffRecord,
  AttendanceStudent,
  AttendanceStudentRecord,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceSettingsService } from '../setup/settings.service';
import { AttendanceAccessService } from './attendance-access.service';
import { BusinessException } from './business-exception';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import {
  DayOutcome,
  DayRule,
  MIN_PUNCH_GAP_MINUTES,
  addDays,
  evaluateDay,
  hhmmToMinutes,
  localParts,
  localToInstant,
  toDateOnly,
  ymd,
} from './attendance-time.util';

/** Used for an employee who has no shift assigned for the day. */
export const DEFAULT_STAFF_RULE: DayRule = {
  start: '09:00',
  end: '17:00',
  lateGraceMinutes: 10,
  earlyGraceMinutes: 10,
  fullDayMinMinutes: 420,
  halfDayMinMinutes: 210,
  overtimeAfterMinutes: 30,
};

export type PunchAction = 'check_in' | 'check_out' | 'duplicate' | 'locked';

export interface PlannedPunch {
  action: PunchAction;
  check_in: Date;
  check_out: Date | null;
}

/**
 * Decides what a new punch means for a day that may already have punches:
 * first punch → check-in; a later one → check-out (last punch wins); one within
 * MIN_PUNCH_GAP_MINUTES of the previous is a duplicate (double scan / device
 * re-send); one earlier than the recorded check-in replaces it (out-of-order upload).
 */
export function planPunch(
  existing: { check_in_at: Date | null; check_out_at: Date | null } | null,
  instant: Date,
): PlannedPunch {
  const gap = MIN_PUNCH_GAP_MINUTES * 60000;
  if (!existing?.check_in_at) return { action: 'check_in', check_in: instant, check_out: null };

  const { check_in_at: inAt, check_out_at: outAt } = existing;
  if (Math.abs(instant.getTime() - inAt.getTime()) < gap) {
    return { action: 'duplicate', check_in: inAt, check_out: outAt };
  }
  if (instant.getTime() < inAt.getTime()) {
    return { action: 'check_in', check_in: instant, check_out: outAt ?? inAt };
  }
  if (outAt && Math.abs(instant.getTime() - outAt.getTime()) < gap) {
    return { action: 'duplicate', check_in: inAt, check_out: outAt };
  }
  if (outAt && instant.getTime() < outAt.getTime()) {
    // Between the recorded in and out: nothing new to learn.
    return { action: 'duplicate', check_in: inAt, check_out: outAt };
  }
  return { action: 'check_out', check_in: inAt, check_out: instant };
}

export interface PunchResult<T> {
  action: PunchAction;
  record: T;
  local_date: string;
}

@Injectable()
export class AttendanceEngineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: AttendanceSettingsService,
    private readonly access: AttendanceAccessService,
  ) {}

  /** Can this user approve pending marks of the given kind? Admins always can. */
  canApprove(actor: AttendancePlatformUser, kind: 'student' | 'staff'): Promise<boolean> {
    return this.access.hasPermission(actor, kind === 'student' ? 'student_attendance' : 'staff_attendance', 'approve');
  }

  // ── Leave overlay ──────────────────────────────────────────────────────────

  /** Dates (YYYY-MM-DD) covered by approved leave, per person, inside [from, to]. */
  async approvedLeaveDays(
    instituteId: string,
    personType: AttendancePersonType,
    ids: number[],
    from: Date,
    to: Date,
  ): Promise<Map<number, Set<string>>> {
    const out = new Map<number, Set<string>>();
    if (ids.length === 0) return out;
    const leaves = await this.prisma.attendanceLeave.findMany({
      where: {
        institute_id: instituteId,
        person_type: personType,
        status: 'approved',
        from_date: { lte: to },
        to_date: { gte: from },
        ...(personType === 'student' ? { student_id: { in: ids } } : { employee_id: { in: ids } }),
      },
    });
    for (const l of leaves) {
      const id = (personType === 'student' ? l.student_id : l.employee_id) as number;
      const set = out.get(id) ?? new Set<string>();
      const start = l.from_date.getTime() < from.getTime() ? from : l.from_date;
      const end = l.to_date.getTime() > to.getTime() ? to : l.to_date;
      for (let d = start; d.getTime() <= end.getTime(); d = addDays(d, 1)) set.add(ymd(d));
      out.set(id, set);
    }
    return out;
  }

  // ── Shifts ─────────────────────────────────────────────────────────────────

  /** The shift rule in force for an employee on a date, or the institute-wide default. */
  async resolveShift(
    instituteId: string,
    employeeId: number,
    date: Date,
  ): Promise<{ shift_id: number | null; rule: DayRule; shift_name: string | null }> {
    const assignment = await this.prisma.attendanceShiftAssignment.findFirst({
      where: {
        institute_id: instituteId,
        employee_id: employeeId,
        effective_from: { lte: date },
        OR: [{ effective_to: null }, { effective_to: { gte: date } }],
        shift: { is_active: true },
      },
      include: { shift: true },
      orderBy: { effective_from: 'desc' },
    });
    if (!assignment) return { shift_id: null, rule: DEFAULT_STAFF_RULE, shift_name: null };
    const s = assignment.shift;
    return {
      shift_id: s.shift_id,
      shift_name: s.name,
      rule: {
        start: s.start_time,
        end: s.end_time,
        lateGraceMinutes: s.late_grace_minutes,
        earlyGraceMinutes: s.early_grace_minutes,
        fullDayMinMinutes: s.full_day_min_minutes,
        halfDayMinMinutes: s.half_day_min_minutes,
        overtimeAfterMinutes: s.overtime_after_minutes,
      },
    };
  }

  // ── Manual entries ─────────────────────────────────────────────────────────

  /**
   * Late / early / worked / overtime for a manual entry. The marker's chosen
   * status always wins; times (HH:mm, institute-local) only contribute minutes.
   */
  manualOutcome(
    status: AttendanceDayStatus,
    date: string,
    checkInTime: string | undefined,
    checkOutTime: string | undefined,
    rule: DayRule,
    timeZone: string,
  ): Pick<DayOutcome, 'late_minutes' | 'early_departure_minutes' | 'worked_minutes' | 'overtime_minutes'> & {
    check_in_at: Date | null;
    check_out_at: Date | null;
  } {
    const empty = {
      check_in_at: null,
      check_out_at: null,
      late_minutes: 0,
      early_departure_minutes: 0,
      worked_minutes: null,
      overtime_minutes: 0,
    };
    if (status !== 'present' && status !== 'half_day') return empty;
    if (!checkInTime) {
      if (checkOutTime) throw new BadRequestException('check_out_time needs a check_in_time');
      return empty;
    }

    const check_in_at = localToInstant(date, checkInTime, timeZone);
    let check_out_at: Date | null = null;
    if (checkOutTime) {
      check_out_at = localToInstant(date, checkOutTime, timeZone);
      // An overnight shift's check-out time is on the next calendar day.
      if (hhmmToMinutes(checkOutTime) <= hhmmToMinutes(checkInTime)) {
        check_out_at = new Date(check_out_at.getTime() + 24 * 60 * 60000);
      }
    }
    const latest = check_out_at ?? check_in_at;
    if (latest.getTime() > Date.now() + 5 * 60000) {
      throw new BusinessException(
        'FUTURE_TIME',
        `Check-in/out time ${checkOutTime ?? checkInTime} on ${date} is in the future`,
      );
    }
    const o = evaluateDay(check_in_at, check_out_at, rule, timeZone);
    return {
      check_in_at,
      check_out_at,
      late_minutes: o.late_minutes,
      early_departure_minutes: o.early_departure_minutes,
      worked_minutes: o.worked_minutes,
      overtime_minutes: o.overtime_minutes,
    };
  }

  // ── Punch handling (biometric / QR / manual check-in-out) ──────────────────

  async studentPunch(
    instituteId: string,
    student: Pick<AttendanceStudent, 'student_id' | 'section_id'>,
    instant: Date,
    source: AttendanceSource,
  ): Promise<PunchResult<AttendanceStudentRecord>> {
    const s = await this.settings.get(instituteId);
    const local = localParts(instant, s.timezone);
    const attendance_date = toDateOnly(local.date);
    const key = {
      student_id_attendance_date_subject_key: { student_id: student.student_id, attendance_date, subject_key: 0 },
    };
    const existing = await this.prisma.attendanceStudentRecord.findUnique({ where: key });
    // An approved correction is the final word for that day: a late-arriving device punch must not undo it.
    if (existing?.source === 'correction') return { action: 'locked', record: existing, local_date: local.date };
    const plan = planPunch(existing, instant);
    if (plan.action === 'duplicate' && existing) {
      return { action: 'duplicate', record: existing, local_date: local.date };
    }

    const o = evaluateDay(plan.check_in, plan.check_out, this.settings.studentRule(s), s.timezone);
    const data = {
      status: o.status as AttendanceDayStatus,
      check_in_at: plan.check_in,
      check_out_at: plan.check_out,
      worked_minutes: o.worked_minutes,
      late_minutes: o.late_minutes,
      early_departure_minutes: o.early_departure_minutes,
      source,
      approval_status: 'approved' as const,
      approved_by: null,
      approved_at: null,
    };
    const record = await this.prisma.attendanceStudentRecord.upsert({
      where: key,
      create: {
        institute_id: instituteId,
        student_id: student.student_id,
        section_id: student.section_id,
        attendance_date,
        subject_key: 0,
        ...data,
      },
      update: data,
    });
    return { action: plan.action, record, local_date: local.date };
  }

  async staffPunch(
    instituteId: string,
    employee: Pick<AttendanceEmployee, 'employee_id'>,
    instant: Date,
    source: AttendanceSource,
  ): Promise<PunchResult<AttendanceStaffRecord>> {
    const s = await this.settings.get(instituteId);
    const local = localParts(instant, s.timezone);
    let attendance_date = toDateOnly(local.date);
    let shift = await this.resolveShift(instituteId, employee.employee_id, attendance_date);
    let existing = await this.prisma.attendanceStaffRecord.findUnique({
      where: { employee_id_attendance_date: { employee_id: employee.employee_id, attendance_date } },
    });

    // Overnight shift: a morning punch closes the previous day's still-open record.
    if (!existing?.check_in_at) {
      const prevDate = addDays(attendance_date, -1);
      const prev = await this.prisma.attendanceStaffRecord.findUnique({
        where: { employee_id_attendance_date: { employee_id: employee.employee_id, attendance_date: prevDate } },
      });
      if (prev?.check_in_at && !prev.check_out_at) {
        const prevShift = await this.resolveShift(instituteId, employee.employee_id, prevDate);
        const overnight = hhmmToMinutes(prevShift.rule.end) <= hhmmToMinutes(prevShift.rule.start);
        const withinShift = instant.getTime() - prev.check_in_at.getTime() < 16 * 60 * 60000;
        if (overnight && withinShift) {
          existing = prev;
          attendance_date = prevDate;
          shift = prevShift;
        }
      }
    }

    if (existing?.source === 'correction') return { action: 'locked', record: existing, local_date: ymd(attendance_date) };
    const plan = planPunch(existing, instant);
    if (plan.action === 'duplicate' && existing) {
      return { action: 'duplicate', record: existing, local_date: ymd(attendance_date) };
    }

    const o = evaluateDay(plan.check_in, plan.check_out, shift.rule, s.timezone);
    const data = {
      shift_id: shift.shift_id,
      status: o.status as AttendanceDayStatus,
      check_in_at: plan.check_in,
      check_out_at: plan.check_out,
      worked_minutes: o.worked_minutes,
      late_minutes: o.late_minutes,
      early_departure_minutes: o.early_departure_minutes,
      overtime_minutes: o.overtime_minutes,
      source,
      approval_status: 'approved' as const,
      approved_by: null,
      approved_at: null,
    };
    const record = await this.prisma.attendanceStaffRecord.upsert({
      where: { employee_id_attendance_date: { employee_id: employee.employee_id, attendance_date } },
      create: {
        institute_id: instituteId,
        employee_id: employee.employee_id,
        attendance_date,
        ...data,
      },
      update: data,
    });
    return { action: plan.action, record, local_date: ymd(attendance_date) };
  }
}

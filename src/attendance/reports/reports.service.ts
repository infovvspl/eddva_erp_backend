import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { PrismaService } from '../../prisma/prisma.service';
import { PdfService } from '../../pdf/pdf.service';
import { StudentAttendanceService } from '../student-attendance/student-attendance.service';
import { StaffAttendanceService } from '../staff-attendance/staff-attendance.service';
import { AttendanceSettingsService } from '../setup/settings.service';
import { AttendanceCalendarService } from '../setup/calendar.service';
import { StaffScopeQueryDto } from '../common/scope.dto';
import { attendancePercentage, localParts, monthRange, toDateOnly, ymd } from '../common/attendance-time.util';
import { connectivityOf } from '../biometric/biometric.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import type { AttReach } from '../common/attendance-scope.service';

/** What every report builder works with: who asked, their institute, and the branches they reach. */
interface Ctx {
  actor: AttActor;
  instituteId: string;
  r: AttReach;
}

export interface ReportColumn {
  key: string;
  label: string;
  /** Right-aligned numeric column. */
  numeric?: boolean;
}

export interface ReportTable {
  report: string;
  title: string;
  subtitle: string;
  columns: ReportColumn[];
  rows: Array<Record<string, string | number | boolean | null>>;
}

export const REPORT_KEYS = [
  'student-daily',
  'student-monthly',
  'student-wise',
  'student-history',
  'class-wise',
  'branch-wise',
  'student-absent',
  'student-late-early',
  'attendance-percentage',
  'student-defaulters',
  'staff-daily',
  'staff-monthly',
  'staff-wise',
  'staff-history',
  'staff-late-early',
  'biometric-device',
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const minutesLabel = (m: number | null | undefined) => (m ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : '');

function escapeHtml(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

@Injectable()
export class AttendanceReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
    private readonly students: StudentAttendanceService,
    private readonly staff: StaffAttendanceService,
    private readonly settings: AttendanceSettingsService,
    private readonly calendar: AttendanceCalendarService,
    private readonly scope: AttendanceScopeService,
  ) {}

  private async today(instituteId: string): Promise<string> {
    return localParts(new Date(), (await this.settings.get(instituteId)).timezone).date;
  }

  /** year/month default to the current month; from/to default to that month's bounds. */
  private async period(instituteId: string, q: StaffScopeQueryDto) {
    const today = await this.today(instituteId);
    const [cy, cm] = today.split('-').map(Number);
    const year = q.year ?? cy;
    const month = q.month ?? cm;
    const bounds = monthRange(year, month);
    const from = q.from ? toDateOnly(q.from) : bounds.from;
    const to = q.to ? toDateOnly(q.to) : bounds.to;
    if (to < from) throw new BadRequestException('to cannot be before from');
    return { today, year, month, from, to, label: q.from || q.to ? `${ymd(from)} to ${ymd(to)}` : `${MONTHS[month - 1]} ${year}` };
  }

  async build(actor: AttActor, report: string, q: StaffScopeQueryDto): Promise<ReportTable> {
    if (!(REPORT_KEYS as readonly string[]).includes(report)) {
      throw new NotFoundException(`Unknown report "${report}". Available: ${REPORT_KEYS.join(', ')}`);
    }
    // Every report is read through the caller's branches: one reach, worked out once per request.
    const c: Ctx = { actor, instituteId: actor.institute_id, r: await this.scope.reachOf(actor, 'erp.attendance.report.view') };
    switch (report as ReportKey) {
      case 'student-daily': return this.studentDaily(c, q);
      case 'student-monthly': return this.studentMonthly(c, q, false);
      case 'student-defaulters': return this.studentMonthly(c, q, true);
      case 'student-wise': return this.studentWise(c, q);
      case 'class-wise': return this.classWise(c, q);
      case 'student-absent': return this.studentAbsent(c, q);
      case 'attendance-percentage': return this.attendancePercentageReport(c, q);
      case 'staff-wise': return this.staffWise(c, q);
      case 'staff-late-early': return this.staffLateEarly(c, q);
      case 'biometric-device': return this.biometricDevice(c, q);
      case 'student-history': return this.studentHistory(c, q);
      case 'student-late-early': return this.studentLateEarly(c, q);
      case 'branch-wise': return this.branchWise(c, q);
      case 'staff-daily': return this.staffDaily(c, q);
      case 'staff-monthly': return this.staffMonthly(c, q);
      case 'staff-history': return this.staffHistory(c, q);
    }
  }

  // ── Report builders ────────────────────────────────────────────────────────

  private async studentDaily(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const date = q.date ?? (await this.today(instituteId));
    const d = await this.students.daily(c.actor, date, q);
    return {
      report: 'student-daily',
      title: 'Student Attendance — Daily (Class & Section wise)',
      subtitle: `Date: ${d.date}`,
      columns: [
        { key: 'branch', label: 'Branch' }, { key: 'class', label: 'Class' }, { key: 'section', label: 'Section' },
        { key: 'total_students', label: 'Students', numeric: true }, { key: 'present', label: 'Present', numeric: true },
        { key: 'absent', label: 'Absent', numeric: true }, { key: 'half_day', label: 'Half Day', numeric: true },
        { key: 'leave', label: 'Leave', numeric: true }, { key: 'late', label: 'Late', numeric: true },
        { key: 'unmarked', label: 'Unmarked', numeric: true }, { key: 'percentage', label: 'Attendance %', numeric: true },
      ],
      rows: d.sections,
    };
  }

  private async studentMonthly(c: Ctx, q: StaffScopeQueryDto, defaultersOnly: boolean): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const m = await this.students.monthly(c.actor, p.year, p.month, q);
    const rows = defaultersOnly ? m.students.filter((s) => s.below_threshold) : m.students;
    return {
      report: defaultersOnly ? 'student-defaulters' : 'student-monthly',
      title: defaultersOnly ? `Low Attendance Students (below ${m.low_attendance_threshold}%)` : 'Student Attendance — Monthly Percentage',
      subtitle: `${MONTHS[p.month - 1]} ${p.year} · ${m.working_days} working day(s)`,
      columns: [
        { key: 'branch', label: 'Branch' }, { key: 'class', label: 'Class' }, { key: 'section', label: 'Section' },
        { key: 'roll_no', label: 'Roll' }, { key: 'admission_no', label: 'Adm. No' }, { key: 'name', label: 'Student' },
        { key: 'present', label: 'Present', numeric: true }, { key: 'absent', label: 'Absent', numeric: true },
        { key: 'half_day', label: 'Half Day', numeric: true }, { key: 'leave', label: 'Leave', numeric: true },
        { key: 'late', label: 'Late', numeric: true }, { key: 'early_departure', label: 'Early Dep.', numeric: true },
        { key: 'percentage', label: 'Attendance %', numeric: true },
      ],
      rows,
    };
  }

  private async studentHistory(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    if (!q.student_id) throw new BadRequestException('student_id is required for the student-history report');
    const p = await this.period(instituteId, q);
    const h = await this.students.history(c.actor, q.student_id, ymd(p.from), ymd(p.to));
    return {
      report: 'student-history',
      title: `Attendance History — ${h.student.name}`,
      subtitle: `${h.student.admission_no} · ${h.student.section.class.name} ${h.student.section.name} · ${h.from} to ${h.to} · ${h.summary?.percentage ?? '—'}%`,
      columns: [
        { key: 'date', label: 'Date' }, { key: 'subject', label: 'Subject' }, { key: 'status', label: 'Status' },
        { key: 'check_in', label: 'Check-in' }, { key: 'check_out', label: 'Check-out' },
        { key: 'late_minutes', label: 'Late (min)', numeric: true }, { key: 'early_departure_minutes', label: 'Early (min)', numeric: true },
        { key: 'source', label: 'Source' }, { key: 'approval_status', label: 'Approval' },
      ],
      rows: await this.withLocalTimes(instituteId, h.records.map((r) => ({
        date: ymd(r.attendance_date),
        subject: r.subject?.name ?? 'Daily',
        status: r.status,
        _in: r.check_in_at,
        _out: r.check_out_at,
        late_minutes: r.late_minutes,
        early_departure_minutes: r.early_departure_minutes,
        source: r.source,
        approval_status: r.approval_status,
      }))),
    };
  }

  private async studentLateEarly(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const records = await this.prisma.attendanceStudentRecord.findMany({
      where: {
        AND: [{ section: this.scope.section(c.r) }],
        institute_id: instituteId,
        subject_key: 0,
        approval_status: 'approved',
        attendance_date: { gte: p.from, lte: p.to },
        OR: [{ late_minutes: { gt: 0 } }, { early_departure_minutes: { gt: 0 } }],
        ...(q.section_id ? { section_id: q.section_id } : {}),
        ...((q.class_id || q.branch_id) ? { section: { class: { ...(q.class_id ? { class_id: q.class_id } : {}), ...(q.branch_id ? { branch_id: q.branch_id } : {}) } } } : {}),
      },
      include: { student: { select: { name: true, admission_no: true } }, section: { select: { name: true, class: { select: { name: true } } } } },
      orderBy: [{ attendance_date: 'desc' }, { section_id: 'asc' }],
    });
    return {
      report: 'student-late-early',
      title: 'Late Arrival & Early Departure — Students',
      subtitle: p.label,
      columns: [
        { key: 'date', label: 'Date' }, { key: 'class', label: 'Class' }, { key: 'section', label: 'Section' },
        { key: 'admission_no', label: 'Adm. No' }, { key: 'name', label: 'Student' },
        { key: 'check_in', label: 'Check-in' }, { key: 'check_out', label: 'Check-out' },
        { key: 'late_minutes', label: 'Late (min)', numeric: true }, { key: 'early_departure_minutes', label: 'Early (min)', numeric: true },
      ],
      rows: await this.withLocalTimes(instituteId, records.map((r) => ({
        date: ymd(r.attendance_date),
        class: r.section.class.name,
        section: r.section.name,
        admission_no: r.student.admission_no,
        name: r.student.name,
        _in: r.check_in_at,
        _out: r.check_out_at,
        late_minutes: r.late_minutes,
        early_departure_minutes: r.early_departure_minutes,
      }))),
    };
  }

  private async branchWise(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const [branches, students, employees] = await Promise.all([
      this.prisma.attendanceBranch.findMany({
        where: { institute_id: instituteId, ...(c.r.unrestricted ? {} : { branch_id: { in: c.r.ids } }), ...(q.branch_id ? { branch_id: q.branch_id } : {}) },
        orderBy: { name: 'asc' },
      }),
      this.prisma.attendanceStudent.findMany({
        where: { AND: [this.scope.student(c.r)], institute_id: instituteId, status: 'active' },
        select: { student_id: true, section: { select: { class: { select: { branch_id: true } } } } },
      }),
      this.prisma.attendanceEmployee.findMany({
        where: { AND: [this.scope.employee(c.r)], institute_id: instituteId, status: 'active' },
        select: { employee_id: true, branch_id: true },
      }),
    ]);
    const [studentSummary, staffSummary] = await Promise.all([
      this.students.summarize(instituteId, students.map((s) => s.student_id), p.from, p.to),
      this.staff.summarize(instituteId, employees.map((e) => e.employee_id), p.from, p.to),
    ]);
    const rows = branches.map((b) => {
      const st = students.filter((s) => s.section.class.branch_id === b.branch_id);
      const em = employees.filter((e) => e.branch_id === b.branch_id);
      const sums = { present: 0, absent: 0, half_day: 0, leave: 0, late: 0 };
      for (const s of st) {
        const x = studentSummary.get(s.student_id)!;
        sums.present += x.present; sums.absent += x.absent; sums.half_day += x.half_day; sums.leave += x.leave; sums.late += x.late;
      }
      const staffTotals = { present: 0, absent: 0, unmarked: 0 };
      for (const e of em) {
        const x = staffSummary.get(e.employee_id)!;
        staffTotals.present += x.present + x.half_day * 0.5; staffTotals.absent += x.absent; staffTotals.unmarked += x.unmarked;
      }
      return {
        branch: b.name,
        students: st.length,
        present: sums.present,
        absent: sums.absent,
        half_day: sums.half_day,
        leave: sums.leave,
        late: sums.late,
        percentage: attendancePercentage(sums),
        employees: em.length,
        staff_present_days: staffTotals.present,
        staff_absent_days: staffTotals.absent,
      };
    });
    return {
      report: 'branch-wise',
      title: 'Branch-wise Attendance',
      subtitle: p.label,
      columns: [
        { key: 'branch', label: 'Branch' }, { key: 'students', label: 'Students', numeric: true },
        { key: 'present', label: 'Present (days)', numeric: true }, { key: 'absent', label: 'Absent (days)', numeric: true },
        { key: 'half_day', label: 'Half Days', numeric: true }, { key: 'leave', label: 'Leave (days)', numeric: true },
        { key: 'late', label: 'Late', numeric: true }, { key: 'percentage', label: 'Student %', numeric: true },
        { key: 'employees', label: 'Employees', numeric: true },
        { key: 'staff_present_days', label: 'Staff Present (days)', numeric: true }, { key: 'staff_absent_days', label: 'Staff Absent (days)', numeric: true },
      ],
      rows,
    };
  }

  private async staffDaily(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const date = q.date ?? (await this.today(instituteId));
    const sheet = await this.staff.sheet(c.actor, date, q);
    return {
      report: 'staff-daily',
      title: 'Staff Attendance — Daily',
      subtitle: `Date: ${sheet.date}${sheet.holiday_name ? ` (${sheet.holiday_name})` : ''}`,
      columns: [
        { key: 'employee_code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'employee_type', label: 'Type' },
        { key: 'department', label: 'Department' }, { key: 'shift', label: 'Shift' }, { key: 'status', label: 'Status' },
        { key: 'check_in', label: 'Check-in' }, { key: 'check_out', label: 'Check-out' },
        { key: 'late_minutes', label: 'Late (min)', numeric: true }, { key: 'early_departure_minutes', label: 'Early (min)', numeric: true },
        { key: 'overtime', label: 'Overtime' },
      ],
      rows: await this.withLocalTimes(instituteId, sheet.employees.map((e) => ({
        employee_code: e.employee_code,
        name: e.name,
        employee_type: e.employee_type,
        department: e.department,
        shift: e.shift?.name ?? '',
        status: e.record ? (e.record.approval_status === 'pending' ? `${e.record.status} (pending)` : e.record.status) : e.on_approved_leave ? 'leave' : 'unmarked',
        _in: e.record?.check_in_at ?? null,
        _out: e.record?.check_out_at ?? null,
        late_minutes: e.record?.late_minutes ?? 0,
        early_departure_minutes: e.record?.early_departure_minutes ?? 0,
        overtime: minutesLabel(e.record?.overtime_minutes),
      }))),
    };
  }

  private async staffMonthly(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const m = await this.staff.monthlySummary(c.actor, p.year, p.month, q);
    return {
      report: 'staff-monthly',
      title: 'Staff Attendance — Monthly Summary',
      subtitle: `${MONTHS[p.month - 1]} ${p.year} · ${m.working_days} working day(s)`,
      columns: [
        { key: 'employee_code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'employee_type', label: 'Type' },
        { key: 'branch', label: 'Branch' }, { key: 'present', label: 'Present', numeric: true }, { key: 'absent', label: 'Absent', numeric: true },
        { key: 'half_day', label: 'Half Day', numeric: true }, { key: 'leave', label: 'Leave', numeric: true },
        { key: 'holiday', label: 'Holidays', numeric: true }, { key: 'week_off', label: 'Week Off', numeric: true },
        { key: 'unmarked', label: 'Unmarked', numeric: true }, { key: 'late', label: 'Late', numeric: true },
        { key: 'early_departure', label: 'Early Dep.', numeric: true }, { key: 'overtime', label: 'Overtime' },
        { key: 'payable_days', label: 'Payable Days', numeric: true },
      ],
      rows: m.employees.map((e) => ({ ...e, overtime: minutesLabel(e.overtime_minutes) })),
    };
  }

  private async staffHistory(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    if (!q.employee_id) throw new BadRequestException('employee_id is required for the staff-history report');
    const p = await this.period(instituteId, q);
    const h = await this.staff.history(c.actor, q.employee_id, ymd(p.from), ymd(p.to));
    return {
      report: 'staff-history',
      title: `Attendance History — ${h.employee.name}`,
      subtitle: `${h.employee.employee_code} · ${h.from} to ${h.to}`,
      columns: [
        { key: 'date', label: 'Date' }, { key: 'shift', label: 'Shift' }, { key: 'status', label: 'Status' },
        { key: 'check_in', label: 'Check-in' }, { key: 'check_out', label: 'Check-out' },
        { key: 'late_minutes', label: 'Late (min)', numeric: true }, { key: 'early_departure_minutes', label: 'Early (min)', numeric: true },
        { key: 'overtime', label: 'Overtime' }, { key: 'source', label: 'Source' }, { key: 'approval_status', label: 'Approval' },
      ],
      rows: await this.withLocalTimes(instituteId, h.records.map((r) => ({
        date: ymd(r.attendance_date),
        shift: r.shift?.name ?? '',
        status: r.status,
        _in: r.check_in_at,
        _out: r.check_out_at,
        late_minutes: r.late_minutes,
        early_departure_minutes: r.early_departure_minutes,
        overtime: minutesLabel(r.overtime_minutes),
        source: r.source,
        approval_status: r.approval_status,
      }))),
    };
  }


  // ── Range-based student reports ────────────────────────────────────────────

  /** Active students in scope, with the labels the reports show. */
  private scopedStudents(c: Ctx, q: StaffScopeQueryDto) {
    const instituteId = c.instituteId;
    return this.prisma.attendanceStudent.findMany({
      where: {
        AND: [this.scope.student(c.r)],
        institute_id: instituteId,
        status: 'active',
        ...(q.section_id ? { section_id: q.section_id } : {}),
        ...(q.class_id || q.branch_id
          ? { section: { class: { ...(q.class_id ? { class_id: q.class_id } : {}), ...(q.branch_id ? { branch_id: q.branch_id } : {}) } } }
          : {}),
      },
      select: {
        student_id: true, name: true, roll_no: true, admission_no: true, guardian_phone: true,
        section: { select: { section_id: true, name: true, class: { select: { class_id: true, name: true, branch: { select: { branch_id: true, name: true } } } } } },
      },
      orderBy: [{ section_id: 'asc' }, { roll_no: 'asc' }, { name: 'asc' }],
    });
  }

  private async studentRangeRows(c: Ctx, q: StaffScopeQueryDto, from: Date, to: Date) {
    const instituteId = c.instituteId;
    const students = await this.scopedStudents(c, q);
    const summaries = await this.students.summarize(instituteId, students.map((s) => s.student_id), from, to, q.subject_id);
    return students.map((s) => ({
      student_id: s.student_id,
      branch: s.section.class.branch.name,
      class: s.section.class.name,
      section: s.section.name,
      roll_no: s.roll_no,
      admission_no: s.admission_no,
      name: s.name,
      ...summaries.get(s.student_id)!,
    }));
  }

  private async studentWise(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    return {
      report: 'student-wise',
      title: 'Student-wise Attendance',
      subtitle: p.label,
      columns: [
        { key: 'branch', label: 'Branch' }, { key: 'class', label: 'Class' }, { key: 'section', label: 'Section' },
        { key: 'roll_no', label: 'Roll' }, { key: 'admission_no', label: 'Adm. No' }, { key: 'name', label: 'Student' },
        { key: 'present', label: 'Present', numeric: true }, { key: 'absent', label: 'Absent', numeric: true },
        { key: 'half_day', label: 'Half Day', numeric: true }, { key: 'leave', label: 'Leave', numeric: true },
        { key: 'late', label: 'Late', numeric: true }, { key: 'early_departure', label: 'Early Dep.', numeric: true },
        { key: 'percentage', label: 'Attendance %', numeric: true },
      ],
      rows: await this.studentRangeRows(c, q, p.from, p.to),
    };
  }

  private async classWise(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const rows = await this.studentRangeRows(c, q, p.from, p.to);
    const students = await this.scopedStudents(c, q);
    const classOf = new Map(students.map((s) => [s.student_id, s.section.class]));
    const groups = new Map<number, { branch: string; class: string; students: number; present: number; absent: number; half_day: number; leave: number; late: number }>();
    for (const r of rows) {
      const c = classOf.get(r.student_id)!;
      const g = groups.get(c.class_id) ?? { branch: c.branch.name, class: c.name, students: 0, present: 0, absent: 0, half_day: 0, leave: 0, late: 0 };
      g.students++; g.present += r.present; g.absent += r.absent; g.half_day += r.half_day; g.leave += r.leave; g.late += r.late;
      groups.set(c.class_id, g);
    }
    return {
      report: 'class-wise',
      title: 'Class-wise Attendance',
      subtitle: p.label,
      columns: [
        { key: 'branch', label: 'Branch' }, { key: 'class', label: 'Class' }, { key: 'students', label: 'Students', numeric: true },
        { key: 'present', label: 'Present (days)', numeric: true }, { key: 'absent', label: 'Absent (days)', numeric: true },
        { key: 'half_day', label: 'Half Days', numeric: true }, { key: 'leave', label: 'Leave (days)', numeric: true },
        { key: 'late', label: 'Late', numeric: true }, { key: 'percentage', label: 'Attendance %', numeric: true },
      ],
      rows: [...groups.values()].map((g) => ({ ...g, percentage: attendancePercentage(g) })),
    };
  }

  private async attendancePercentageReport(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const threshold = Number((await this.settings.get(instituteId)).low_attendance_threshold);
    const rows = (await this.studentRangeRows(c, q, p.from, p.to))
      .sort((a, b) => (a.percentage ?? 101) - (b.percentage ?? 101) || a.name.localeCompare(b.name))
      .map((r, i) => ({
        rank: i + 1,
        ...r,
        band: r.percentage === null ? 'No data' : r.percentage >= 90 ? 'Excellent (90%+)' : r.percentage >= threshold ? 'Good' : `Low (below ${threshold}%)`,
      }));
    return {
      report: 'attendance-percentage',
      title: 'Attendance Percentage — lowest first',
      subtitle: `${p.label} · low-attendance threshold ${threshold}%`,
      columns: [
        { key: 'rank', label: '#', numeric: true }, { key: 'class', label: 'Class' }, { key: 'section', label: 'Section' },
        { key: 'admission_no', label: 'Adm. No' }, { key: 'name', label: 'Student' },
        { key: 'present', label: 'Present', numeric: true }, { key: 'absent', label: 'Absent', numeric: true },
        { key: 'half_day', label: 'Half Day', numeric: true }, { key: 'leave', label: 'Leave', numeric: true },
        { key: 'percentage', label: 'Attendance %', numeric: true }, { key: 'band', label: 'Band' },
      ],
      rows,
    };
  }

  private async studentAbsent(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const date = q.date ? toDateOnly(q.date) : null;
    const records = await this.prisma.attendanceStudentRecord.findMany({
      where: {
        AND: [{ section: this.scope.section(c.r) }],
        institute_id: instituteId,
        subject_key: 0,
        status: 'absent',
        approval_status: 'approved',
        attendance_date: date ? date : { gte: p.from, lte: p.to },
        ...(q.section_id ? { section_id: q.section_id } : {}),
        ...((q.class_id || q.branch_id) ? { section: { class: { ...(q.class_id ? { class_id: q.class_id } : {}), ...(q.branch_id ? { branch_id: q.branch_id } : {}) } } } : {}),
      },
      include: {
        student: { select: { name: true, admission_no: true, roll_no: true, guardian_name: true, guardian_phone: true } },
        section: { select: { name: true, class: { select: { name: true } } } },
      },
      orderBy: [{ attendance_date: 'desc' }, { section_id: 'asc' }],
    });
    return {
      report: 'student-absent',
      title: 'Absent Students',
      subtitle: date ? `Date: ${ymd(date)} · ${records.length} absent` : `${p.label} · ${records.length} absence(s)`,
      columns: [
        { key: 'date', label: 'Date' }, { key: 'class', label: 'Class' }, { key: 'section', label: 'Section' },
        { key: 'roll_no', label: 'Roll' }, { key: 'admission_no', label: 'Adm. No' }, { key: 'name', label: 'Student' },
        { key: 'guardian_name', label: 'Guardian' }, { key: 'guardian_phone', label: 'Guardian phone' }, { key: 'remarks', label: 'Remarks' },
      ],
      rows: records.map((r) => ({
        date: ymd(r.attendance_date),
        class: r.section.class.name,
        section: r.section.name,
        roll_no: r.student.roll_no,
        admission_no: r.student.admission_no,
        name: r.student.name,
        guardian_name: r.student.guardian_name,
        guardian_phone: r.student.guardian_phone,
        remarks: r.remarks,
      })),
    };
  }

  // ── Range-based staff reports ──────────────────────────────────────────────

  private async staffWise(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: {
        AND: [this.scope.employee(c.r)],
        institute_id: instituteId,
        status: 'active',
        ...(q.branch_id ? { branch_id: q.branch_id } : {}),
        ...(q.employee_type ? { employee_type: q.employee_type } : {}),
      },
      include: { branch: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    const sums = await this.staff.summarize(instituteId, employees.map((e) => e.employee_id), p.from, p.to);
    return {
      report: 'staff-wise',
      title: 'Staff-wise Attendance',
      subtitle: p.label,
      columns: [
        { key: 'employee_code', label: 'Code' }, { key: 'name', label: 'Name' }, { key: 'employee_type', label: 'Type' },
        { key: 'branch', label: 'Branch' }, { key: 'present', label: 'Present', numeric: true }, { key: 'absent', label: 'Absent', numeric: true },
        { key: 'half_day', label: 'Half Day', numeric: true }, { key: 'leave', label: 'Leave', numeric: true },
        { key: 'holiday', label: 'Holidays', numeric: true }, { key: 'week_off', label: 'Week Off', numeric: true },
        { key: 'unmarked', label: 'Unmarked', numeric: true }, { key: 'late', label: 'Late', numeric: true },
        { key: 'early_departure', label: 'Early Dep.', numeric: true }, { key: 'overtime', label: 'Overtime' },
        { key: 'payable_days', label: 'Payable Days', numeric: true },
      ],
      rows: employees.map((e) => {
        const x = sums.get(e.employee_id)!;
        return { employee_code: e.employee_code, name: e.name, employee_type: e.employee_type, branch: e.branch.name, ...x, overtime: minutesLabel(x.overtime_minutes) };
      }),
    };
  }

  private async staffLateEarly(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const records = await this.prisma.attendanceStaffRecord.findMany({
      where: {
        AND: [{ employee: this.scope.employee(c.r) }],
        institute_id: instituteId,
        approval_status: 'approved',
        attendance_date: { gte: p.from, lte: p.to },
        OR: [{ late_minutes: { gt: 0 } }, { early_departure_minutes: { gt: 0 } }, { overtime_minutes: { gt: 0 } }],
        employee: {
          ...(q.branch_id ? { branch_id: q.branch_id } : {}),
          ...(q.employee_type ? { employee_type: q.employee_type } : {}),
          ...(q.employee_id ? { employee_id: q.employee_id } : {}),
        },
      },
      include: { employee: { select: { name: true, employee_code: true, employee_type: true } }, shift: { select: { name: true } } },
      orderBy: [{ attendance_date: 'desc' }, { employee_id: 'asc' }],
    });
    return {
      report: 'staff-late-early',
      title: 'Late Arrival, Early Departure & Overtime — Staff',
      subtitle: p.label,
      columns: [
        { key: 'date', label: 'Date' }, { key: 'employee_code', label: 'Code' }, { key: 'name', label: 'Name' },
        { key: 'shift', label: 'Shift' }, { key: 'check_in', label: 'Check-in' }, { key: 'check_out', label: 'Check-out' },
        { key: 'late_minutes', label: 'Late (min)', numeric: true }, { key: 'early_departure_minutes', label: 'Early (min)', numeric: true },
        { key: 'overtime', label: 'Overtime' },
      ],
      rows: await this.withLocalTimes(instituteId, records.map((r) => ({
        date: ymd(r.attendance_date),
        employee_code: r.employee.employee_code,
        name: r.employee.name,
        shift: r.shift?.name ?? '',
        _in: r.check_in_at,
        _out: r.check_out_at,
        late_minutes: r.late_minutes,
        early_departure_minutes: r.early_departure_minutes,
        overtime: minutesLabel(r.overtime_minutes),
      }))),
    };
  }

  // ── Biometric ──────────────────────────────────────────────────────────────

  private async biometricDevice(c: Ctx, q: StaffScopeQueryDto): Promise<ReportTable> {
    const instituteId = c.instituteId;
    const p = await this.period(instituteId, q);
    const upTo = new Date(p.to.getTime() + 24 * 60 * 60000);
    const settings = await this.settings.get(instituteId);
    const devices = await this.prisma.attendanceBiometricDevice.findMany({
      where: { AND: [this.scope.device(c.r)], institute_id: instituteId, ...(q.branch_id ? { branch_id: q.branch_id } : {}) },
      include: { branch: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    const ids = devices.map((d) => d.device_id);
    const inRange = { gte: p.from, lt: upTo };
    const [punches, processed, delayed, firstLast, syncs] = await Promise.all([
      this.prisma.attendanceBiometricPunch.groupBy({ by: ['device_id'], where: { device_id: { in: ids }, punched_at: inRange }, _count: { _all: true } }),
      this.prisma.attendanceBiometricPunch.groupBy({ by: ['device_id'], where: { device_id: { in: ids }, punched_at: inRange, processed: true }, _count: { _all: true } }),
      this.prisma.attendanceBiometricPunch.groupBy({ by: ['device_id'], where: { device_id: { in: ids }, punched_at: inRange, is_delayed: true }, _count: { _all: true } }),
      this.prisma.attendanceBiometricPunch.groupBy({ by: ['device_id'], where: { device_id: { in: ids }, punched_at: inRange }, _min: { punched_at: true }, _max: { punched_at: true } }),
      this.prisma.attendanceSyncLog.groupBy({
        by: ['device_id', 'status'],
        where: { device_id: { in: ids }, received_at: inRange },
        _count: { _all: true },
        _sum: { duplicate_count: true, rejected_count: true },
      }),
    ]);
    const by = <T extends { device_id: number }>(rows: T[]) => new Map(rows.map((r) => [r.device_id, r]));
    const punchBy = by(punches); const procBy = by(processed); const delBy = by(delayed); const flBy = by(firstLast);
    const now = new Date();

    const tz = settings.timezone;
    const fmt = (d: Date | null | undefined) => {
      if (!d) return '';
      const l = localParts(d, tz);
      return `${l.date} ${String(Math.floor(l.minutes / 60)).padStart(2, '0')}:${String(l.minutes % 60).padStart(2, '0')}`;
    };

    return {
      report: 'biometric-device',
      title: 'Biometric Device Report',
      subtitle: p.label,
      columns: [
        { key: 'device', label: 'Device' }, { key: 'serial_number', label: 'Serial' }, { key: 'branch', label: 'Branch' },
        { key: 'connectivity', label: 'Connectivity' }, { key: 'last_seen', label: 'Last seen' },
        { key: 'punches', label: 'Punches', numeric: true }, { key: 'processed', label: 'Matched', numeric: true },
        { key: 'unmatched', label: 'Unmatched', numeric: true }, { key: 'delayed', label: 'Delayed (offline)', numeric: true },
        { key: 'duplicates', label: 'Duplicates', numeric: true }, { key: 'syncs', label: 'Syncs', numeric: true },
        { key: 'failed_syncs', label: 'Failed / partial', numeric: true }, { key: 'rejected', label: 'Rejected', numeric: true },
        { key: 'first_punch', label: 'First punch' }, { key: 'last_punch', label: 'Last punch' },
      ],
      rows: devices.map((d) => {
        const total = punchBy.get(d.device_id)?._count._all ?? 0;
        const matched = procBy.get(d.device_id)?._count._all ?? 0;
        const rowsFor = syncs.filter((x) => x.device_id === d.device_id);
        return {
          device: d.name,
          serial_number: d.serial_number,
          branch: d.branch?.name ?? '',
          connectivity: connectivityOf(d, settings.device_offline_after_minutes, now).connectivity,
          last_seen: fmt(d.last_seen_at),
          punches: total,
          processed: matched,
          unmatched: total - matched,
          delayed: delBy.get(d.device_id)?._count._all ?? 0,
          duplicates: rowsFor.reduce((n, x) => n + (x._sum.duplicate_count ?? 0), 0),
          syncs: rowsFor.reduce((n, x) => n + x._count._all, 0),
          failed_syncs: rowsFor.filter((x) => x.status !== 'success').reduce((n, x) => n + x._count._all, 0),
          rejected: rowsFor.reduce((n, x) => n + (x._sum.rejected_count ?? 0), 0),
          first_punch: fmt(flBy.get(d.device_id)?._min.punched_at),
          last_punch: fmt(flBy.get(d.device_id)?._max.punched_at),
        };
      }),
    };
  }

  /** Replaces `_in` / `_out` instants with institute-local HH:mm strings in `check_in` / `check_out`. */
  private async withLocalTimes(
    instituteId: string,
    rows: Array<Record<string, unknown>>,
  ): Promise<Array<Record<string, string | number | boolean | null>>> {
    const tz = (await this.settings.get(instituteId)).timezone;
    const fmt = (d: unknown) => {
      if (!(d instanceof Date)) return '';
      const l = localParts(d, tz);
      return `${String(Math.floor(l.minutes / 60)).padStart(2, '0')}:${String(l.minutes % 60).padStart(2, '0')}`;
    };
    return rows.map((r) => {
      const { _in, _out, ...rest } = r;
      return { ...(rest as Record<string, string | number | boolean | null>), check_in: fmt(_in), check_out: fmt(_out) };
    });
  }

  // ── Renderers ──────────────────────────────────────────────────────────────

  async toXlsx(t: ReportTable): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.created = new Date();
    const ws = wb.addWorksheet(t.title.slice(0, 28).replace(/[\\/?*[\]:]/g, ' '));
    ws.addRow([t.title]).font = { bold: true, size: 14 };
    ws.addRow([t.subtitle]).font = { italic: true, color: { argb: 'FF555555' } };
    ws.addRow([]);
    const header = ws.addRow(t.columns.map((c) => c.label));
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    header.eachCell((cell) => {
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A8A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
    for (const r of t.rows) ws.addRow(t.columns.map((c) => r[c.key] ?? ''));
    t.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      const longest = Math.max(c.label.length, ...t.rows.map((r) => String(r[c.key] ?? '').length));
      col.width = Math.min(40, Math.max(10, longest + 2));
      if (c.numeric) col.alignment = { horizontal: 'right' };
    });
    ws.views = [{ state: 'frozen', ySplit: 4 }];
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: t.columns.length } };
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  toCsv(t: ReportTable): string {
    const esc = (v: unknown) => {
      const s = String(v ?? '');
      // Neutralise spreadsheet formula injection from user-entered text such as student names.
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    return [t.columns.map((c) => esc(c.label)).join(','), ...t.rows.map((r) => t.columns.map((c) => esc(r[c.key])).join(','))].join('\n');
  }

  toPdf(t: ReportTable): Promise<Buffer> {
    const head = t.columns.map((c) => `<th class="${c.numeric ? 'n' : ''}">${escapeHtml(c.label)}</th>`).join('');
    const body = t.rows
      .map((r) => `<tr>${t.columns.map((c) => `<td class="${c.numeric ? 'n' : ''}">${escapeHtml(r[c.key])}</td>`).join('')}</tr>`)
      .join('');
    const size = t.columns.length > 11 ? 7 : t.columns.length > 8 ? 8 : 9;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:${size}px}
      h1{font-size:15px;margin:0 0 2px}.sub{color:#555;margin:0 0 10px;font-size:10px}
      table{width:100%;border-collapse:collapse}th{background:#1e3a8a;color:#fff;padding:4px 5px;text-align:left}
      td{padding:3px 5px;border-bottom:1px solid #ddd}tr:nth-child(even) td{background:#f6f8fc}.n{text-align:right}
      .foot{margin-top:8px;color:#777;font-size:8px}
    </style></head><body><h1>${escapeHtml(t.title)}</h1><p class="sub">${escapeHtml(t.subtitle)}</p>
    <table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${t.columns.length}">No data for this selection.</td></tr>`}</tbody></table>
    <p class="foot">Generated ${escapeHtml(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC · ${t.rows.length} row(s)</p></body></html>`;
    return this.pdf.generateHtmlPdf(html);
  }
}

import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceDayStatus, AttendanceEmployeeType, Prisma } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { AttendanceNotificationService } from '../common/attendance-notification.service';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import { AttendanceSettingsService } from '../setup/settings.service';
import { AttendanceCalendarService } from '../setup/calendar.service';
import { HHMM_PATTERN, eachDay, localParts, monthRange, toDateOnly, ymd } from '../common/attendance-time.util';

const MARKABLE = ['present', 'absent', 'half_day', 'leave'] as const;

export class StaffMarkEntryDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  employee_id: number;

  @ApiProperty({ enum: MARKABLE, example: 'present' })
  @IsIn(MARKABLE as unknown as string[])
  status: 'present' | 'absent' | 'half_day' | 'leave';

  @ApiPropertyOptional({ example: '09:05', description: 'Institute-local; used to compute late arrival' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'check_in_time must be HH:mm' })
  check_in_time?: string;

  @ApiPropertyOptional({ example: '17:40', description: 'Institute-local; used for early departure and overtime' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'check_out_time must be HH:mm' })
  check_out_time?: string;

  @ApiPropertyOptional({ example: 'Medical appointment' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  remarks?: string;
}

export class MarkStaffAttendanceDto {
  @ApiProperty({ example: '2026-11-23' })
  @IsDateString()
  date: string;

  @ApiProperty({ type: [StaffMarkEntryDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => StaffMarkEntryDto)
  entries: StaffMarkEntryDto[];
}

export class StaffPunchDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  employee_id: number;

  @ApiPropertyOptional({ example: '2026-11-23T09:05:00+05:30', description: 'Defaults to now' })
  @IsOptional()
  @IsDateString()
  at?: string;
}

export class QueryStaffPendingDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() branch_id?: number;
  @ApiPropertyOptional({ example: '2026-11-23' }) @IsOptional() @IsDateString() date?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

export interface StaffSummary {
  present: number;
  absent: number;
  half_day: number;
  leave: number;
  holiday: number;
  week_off: number;
  unmarked: number;
  late: number;
  early_departure: number;
  overtime_minutes: number;
  worked_minutes: number;
  payable_days: number;
}

@Injectable()
export class StaffAttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly notifications: AttendanceNotificationService,
    private readonly engine: AttendanceEngineService,
    private readonly settings: AttendanceSettingsService,
    private readonly calendar: AttendanceCalendarService,
    private readonly scope: AttendanceScopeService,
  ) {}

  private async assertNotFuture(instituteId: string, date: string) {
    const s = await this.settings.get(instituteId);
    const today = localParts(new Date(), s.timezone).date;
    if (date.slice(0, 10) > today) {
      throw new BusinessException('FUTURE_DATE', `Cannot mark attendance for a future date (${date.slice(0, 10)})`);
    }
  }

  private employeeFilter(q: { branch_id?: number; employee_type?: AttendanceEmployeeType }) {
    return {
      ...(q.branch_id ? { branch_id: q.branch_id } : {}),
      ...(q.employee_type ? { employee_type: q.employee_type } : {}),
    };
  }

  // ── Register ───────────────────────────────────────────────────────────────

  async sheet(actor: AttActor, date: string, q: { branch_id?: number; employee_type?: AttendanceEmployeeType }) {
    const instituteId = actor.institute_id;
    const day = toDateOnly(date);
    const r = await this.scope.reachOf(actor);
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: { AND: [this.scope.employee(r)], institute_id: instituteId, status: 'active', ...this.employeeFilter(q) },
      orderBy: [{ name: 'asc' }],
      select: { employee_id: true, employee_code: true, name: true, employee_type: true, department: true, designation: true, branch_id: true },
    });
    const ids = employees.map((e) => e.employee_id);
    const [records, leaveDays, calendar, settings] = await Promise.all([
      this.prisma.attendanceStaffRecord.findMany({ where: { institute_id: instituteId, attendance_date: day, employee_id: { in: ids } } }),
      this.engine.approvedLeaveDays(instituteId, 'employee', ids, day, day),
      this.calendar.classifyRange(instituteId, day, day, 'staff'),
      this.settings.get(instituteId),
    ]);
    const recordBy = new Map(records.map((r) => [r.employee_id, r]));
    const dayInfo = calendar.get(ymd(day))!;
    const shifts = await Promise.all(ids.map((id) => this.engine.resolveShift(instituteId, id, day)));

    return {
      date: ymd(day),
      day_kind: dayInfo.kind,
      holiday_name: dayInfo.holiday_name ?? null,
      require_approval: settings.require_approval,
      employees: employees.map((e, i) => ({
        ...e,
        shift: shifts[i].shift_name ? { shift_id: shifts[i].shift_id, name: shifts[i].shift_name, start: shifts[i].rule.start, end: shifts[i].rule.end } : null,
        on_approved_leave: leaveDays.get(e.employee_id)?.has(ymd(day)) ?? false,
        record: recordBy.get(e.employee_id) ?? null,
      })),
    };
  }

  // ── Manual marking ─────────────────────────────────────────────────────────

  async mark(actor: AttActor, dto: MarkStaffAttendanceDto) {
    const instituteId = actor.institute_id;
    const date = dto.date.slice(0, 10);
    await this.assertNotFuture(instituteId, date);
    const day = toDateOnly(date);

    const ids = dto.entries.map((e) => e.employee_id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('An employee appears more than once in entries');
    const r = await this.scope.reachOf(actor);
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: { AND: [{ institute_id: instituteId, employee_id: { in: ids } }, this.scope.employee(r)] },
      select: { employee_id: true, status: true, branch_id: true },
    });
    for (const branchId of new Set(employees.map((e) => e.branch_id))) await this.scope.assertWritable(actor, branchId);
    const known = new Map(employees.map((e) => [e.employee_id, e]));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) throw new NotFoundException(`Employees not found: ${unknown.join(', ')}`);

    const settings = await this.settings.get(instituteId);
    const approver = await this.engine.canApprove(actor, 'staff');
    const needsApproval = settings.require_approval && !approver;
    const existing = await this.prisma.attendanceStaffRecord.findMany({
      where: { institute_id: instituteId, attendance_date: day, employee_id: { in: ids } },
    });
    const existingBy = new Map(existing.map((r) => [r.employee_id, r]));

    const skipped: Array<{ employee_id: number; reason: string }> = [];
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    let pending = 0;
    const now = new Date();

    for (const e of dto.entries) {
      if (known.get(e.employee_id)!.status !== 'active') {
        skipped.push({ employee_id: e.employee_id, reason: 'Employee is inactive' });
        continue;
      }
      const prior = existingBy.get(e.employee_id);
      if (needsApproval && prior && prior.approval_status === 'approved') {
        skipped.push({ employee_id: e.employee_id, reason: 'Already approved — submit a correction request instead' });
        continue;
      }
      const shift = await this.engine.resolveShift(instituteId, e.employee_id, day);
      const o = this.engine.manualOutcome(e.status, date, e.check_in_time, e.check_out_time, shift.rule, settings.timezone);
      if (needsApproval) pending++;
      const data = {
        shift_id: shift.shift_id,
        status: e.status as AttendanceDayStatus,
        check_in_at: o.check_in_at,
        check_out_at: o.check_out_at,
        worked_minutes: o.worked_minutes,
        late_minutes: o.late_minutes,
        early_departure_minutes: o.early_departure_minutes,
        overtime_minutes: o.overtime_minutes,
        source: 'manual' as const,
        approval_status: (needsApproval ? 'pending' : 'approved') as 'pending' | 'approved',
        remarks: e.remarks ?? null,
        marked_by: actor.eddva_user_id,
        approved_by: needsApproval ? null : actor.eddva_user_id,
        approved_at: needsApproval ? null : now,
      };
      ops.push(
        this.prisma.attendanceStaffRecord.upsert({
          where: { employee_id_attendance_date: { employee_id: e.employee_id, attendance_date: day } },
          create: { institute_id: instituteId, employee_id: e.employee_id, attendance_date: day, ...data },
          update: data,
        }),
      );
    }
    if (ops.length) await this.prisma.$transaction(ops);

    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STAFF_RECORD,
      entityId: `staff:${date}`,
      action: 'mark',
      newStatus: needsApproval ? 'pending' : 'approved',
      metadata: { date, saved: ops.length, skipped: skipped.length },
    });
    if (pending > 0) {
      await this.notifications.notify({
        instituteId,
        entityType: ATTENDANCE_ENTITY.STAFF_RECORD,
        entityId: 0,
        eventType: 'staff_attendance_pending_approval',
        message: `${pending} staff attendance mark(s) for ${date} await approval`,
      });
    }
    return { saved: ops.length, pending_approval: pending, skipped };
  }

  async punch(actor: AttActor, dto: StaffPunchDto) {
    const r = await this.scope.reachOf(actor);
    const employee = await this.prisma.attendanceEmployee.findFirst({
      where: { AND: [{ employee_id: dto.employee_id, institute_id: actor.institute_id }, this.scope.employee(r)] },
    });
    if (!employee) throw new NotFoundException(`Employee #${dto.employee_id} not found`);
    await this.scope.assertWritable(actor, employee.branch_id);
    if (employee.status !== 'active') throw new BusinessException('EMPLOYEE_INACTIVE', 'Employee is inactive');
    const at = dto.at ? new Date(dto.at) : new Date();
    if (at.getTime() > Date.now() + 5 * 60000) throw new BusinessException('FUTURE_TIME', 'Cannot record a time in the future');
    const result = await this.engine.staffPunch(actor.institute_id, employee, at, 'manual');
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STAFF_RECORD,
      entityId: String(result.record.record_id),
      action: result.action,
    });
    return { employee: { employee_id: employee.employee_id, name: employee.name }, ...result };
  }

  // ── Approval workflow ──────────────────────────────────────────────────────

  async pending(actor: AttActor, q: QueryStaffPendingDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceStaffRecordWhereInput = {
      AND: [{ employee: this.scope.employee(r) }],
      institute_id: actor.institute_id,
      approval_status: 'pending',
      ...(q.date ? { attendance_date: toDateOnly(q.date) } : {}),
      ...(q.branch_id ? { employee: { branch_id: q.branch_id } } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceStaffRecord.findMany({
        where,
        include: { employee: { select: { employee_id: true, name: true, employee_code: true, employee_type: true } } },
        orderBy: [{ attendance_date: 'desc' }, { employee_id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.attendanceStaffRecord.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  async decide(actor: AttActor, recordIds: number[], action: 'approve' | 'reject') {
    const r = await this.scope.reachOf(actor);
    const rows = await this.prisma.attendanceStaffRecord.findMany({
      where: { institute_id: actor.institute_id, employee: this.scope.employee(r), record_id: { in: recordIds }, approval_status: 'pending' },
      select: { record_id: true, employee: { select: { branch_id: true } } },
    });
    if (rows.length === 0) throw new BusinessException('NOTHING_TO_DECIDE', 'None of those records are pending');
    for (const branchId of new Set(rows.map((x) => x.employee.branch_id))) await this.scope.assertWritable(actor, branchId);
    const approve = action === 'approve';
    const result = await this.prisma.attendanceStaffRecord.updateMany({
      where: { institute_id: actor.institute_id, record_id: { in: rows.map((r) => r.record_id) }, approval_status: 'pending' },
      data: { approval_status: approve ? 'approved' : 'rejected', approved_by: actor.eddva_user_id, approved_at: new Date() },
    });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STAFF_RECORD,
      entityId: 'bulk',
      action,
      oldStatus: 'pending',
      newStatus: approve ? 'approved' : 'rejected',
      metadata: { record_ids: rows.map((r) => r.record_id) },
    });
    return { updated: result.count, skipped: recordIds.length - result.count };
  }

  // ── Summaries ──────────────────────────────────────────────────────────────

  /**
   * Per-employee attendance over a range. Days with no mark are classified from
   * the calendar: holiday / week-off / approved leave, otherwise `unmarked` (past
   * working days only). `payable_days` = present + ½ half-days + leave + holidays + week-offs.
   */
  async summarize(instituteId: string, employeeIds: number[], from: Date, to: Date): Promise<Map<number, StaffSummary>> {
    const blank = (): StaffSummary => ({
      present: 0, absent: 0, half_day: 0, leave: 0, holiday: 0, week_off: 0, unmarked: 0,
      late: 0, early_departure: 0, overtime_minutes: 0, worked_minutes: 0, payable_days: 0,
    });
    const result = new Map<number, StaffSummary>(employeeIds.map((id) => [id, blank()]));
    if (employeeIds.length === 0) return result;

    const [records, leaveDays, calendar, settings] = await Promise.all([
      this.prisma.attendanceStaffRecord.findMany({
        where: { institute_id: instituteId, employee_id: { in: employeeIds }, attendance_date: { gte: from, lte: to }, approval_status: 'approved' },
      }),
      this.engine.approvedLeaveDays(instituteId, 'employee', employeeIds, from, to),
      this.calendar.classifyRange(instituteId, from, to, 'staff'),
      this.settings.get(instituteId),
    ]);
    const recordsBy = new Map<number, Map<string, (typeof records)[number]>>();
    for (const r of records) {
      const m = recordsBy.get(r.employee_id) ?? new Map();
      m.set(ymd(r.attendance_date), r);
      recordsBy.set(r.employee_id, m);
    }
    const today = localParts(new Date(), settings.timezone).date;
    const days = eachDay(from, to).map(ymd);

    for (const id of employeeIds) {
      const s = result.get(id)!;
      for (const d of days) {
        const r = recordsBy.get(id)?.get(d);
        const cal = calendar.get(d)!;
        if (r) {
          if (r.status === 'present') s.present++;
          else if (r.status === 'absent') s.absent++;
          else if (r.status === 'half_day') s.half_day++;
          else if (r.status === 'leave') s.leave++;
          else if (r.status === 'holiday') s.holiday++;
          else if (r.status === 'week_off') s.week_off++;
          if (r.late_minutes > 0) s.late++;
          if (r.early_departure_minutes > 0) s.early_departure++;
          s.overtime_minutes += r.overtime_minutes;
          s.worked_minutes += r.worked_minutes ?? 0;
        } else if (cal.kind === 'holiday') s.holiday++;
        else if (cal.kind === 'week_off') s.week_off++;
        else if (leaveDays.get(id)?.has(d)) s.leave++;
        else if (d <= today) s.unmarked++;
      }
      s.payable_days = s.present + s.half_day * 0.5 + s.leave + s.holiday + s.week_off;
    }
    return result;
  }

  async monthlySummary(actor: AttActor, year: number, month: number, q: { branch_id?: number; employee_type?: AttendanceEmployeeType; employee_id?: number }) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const { from, to } = monthRange(year, month);
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: {
        AND: [this.scope.employee(r)],
        institute_id: instituteId,
        status: 'active',
        ...this.employeeFilter(q),
        ...(q.employee_id ? { employee_id: q.employee_id } : {}),
      },
      include: { branch: { select: { name: true } } },
      orderBy: { name: 'asc' },
    });
    const summaries = await this.summarize(instituteId, employees.map((e) => e.employee_id), from, to);
    const calendar = await this.calendar.classifyRange(instituteId, from, to, 'staff');
    return {
      year,
      month,
      working_days: [...calendar.values()].filter((d) => d.kind === 'working').length,
      employees: employees.map((e) => ({
        employee_id: e.employee_id,
        employee_code: e.employee_code,
        name: e.name,
        employee_type: e.employee_type,
        department: e.department,
        branch: e.branch.name,
        ...summaries.get(e.employee_id)!,
      })),
    };
  }

  async history(actor: AttActor, employeeId: number, from: string, to: string) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const employee = await this.prisma.attendanceEmployee.findFirst({
      where: { AND: [{ employee_id: employeeId, institute_id: instituteId }, this.scope.employee(r)] },
      include: { branch: { select: { name: true } } },
    });
    if (!employee) throw new NotFoundException(`Employee #${employeeId} not found`);
    const f = toDateOnly(from);
    const t = toDateOnly(to);
    if (t < f) throw new BadRequestException('to cannot be before from');
    if (eachDay(f, t).length > 366) throw new BadRequestException('Date range cannot exceed 366 days');
    const [records, summary] = await Promise.all([
      this.prisma.attendanceStaffRecord.findMany({
        where: { institute_id: instituteId, employee_id: employeeId, attendance_date: { gte: f, lte: t } },
        include: { shift: { select: { shift_id: true, name: true } } },
        orderBy: { attendance_date: 'desc' },
      }),
      this.summarize(instituteId, [employeeId], f, t),
    ]);
    return {
      employee: { employee_id: employee.employee_id, name: employee.name, employee_code: employee.employee_code, branch: employee.branch.name },
      from: ymd(f),
      to: ymd(t),
      summary: summary.get(employeeId),
      records,
    };
  }

  /** Counts for one date, used by the dashboard and the daily staff report. */
  async daily(actor: AttActor, date: string, q: { branch_id?: number; employee_type?: AttendanceEmployeeType }) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const day = toDateOnly(date);
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: { AND: [this.scope.employee(r)], institute_id: instituteId, status: 'active', ...this.employeeFilter(q) },
      select: { employee_id: true },
    });
    const ids = employees.map((e) => e.employee_id);
    const records = await this.prisma.attendanceStaffRecord.findMany({
      where: { institute_id: instituteId, attendance_date: day, employee_id: { in: ids }, approval_status: 'approved' },
      select: { status: true, late_minutes: true, early_departure_minutes: true, overtime_minutes: true },
    });
    const counts = { present: 0, absent: 0, half_day: 0, leave: 0, late: 0, early_departure: 0, overtime_minutes: 0 };
    for (const r of records) {
      if (r.status in counts) counts[r.status as 'present' | 'absent' | 'half_day' | 'leave']++;
      if (r.late_minutes > 0) counts.late++;
      if (r.early_departure_minutes > 0) counts.early_departure++;
      counts.overtime_minutes += r.overtime_minutes;
    }
    return { date: ymd(day), total_employees: ids.length, ...counts, unmarked: Math.max(0, ids.length - records.length) };
  }
}

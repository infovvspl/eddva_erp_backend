import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceDayStatus, Prisma } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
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
import {
  HHMM_PATTERN,
  attendancePercentage,
  eachDay,
  localParts,
  monthRange,
  toDateOnly,
  ymd,
} from '../common/attendance-time.util';

const MARKABLE = ['present', 'absent', 'half_day', 'leave'] as const;

export class StudentMarkEntryDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  student_id: number;

  @ApiProperty({ enum: MARKABLE, example: 'present' })
  @IsIn(MARKABLE as unknown as string[])
  status: 'present' | 'absent' | 'half_day' | 'leave';

  @ApiPropertyOptional({ example: '09:12', description: 'Institute-local time; used to compute late arrival (daily attendance only)' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'check_in_time must be HH:mm' })
  check_in_time?: string;

  @ApiPropertyOptional({ example: '14:30', description: 'Institute-local time; used to compute early departure (daily attendance only)' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'check_out_time must be HH:mm' })
  check_out_time?: string;

  @ApiPropertyOptional({ example: 'Fever' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  remarks?: string;
}

export class MarkStudentAttendanceDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  section_id: number;

  @ApiProperty({ example: '2026-11-23' })
  @IsDateString()
  date: string;

  @ApiPropertyOptional({ example: 2, description: 'Omit for daily attendance; set for subject-wise attendance' })
  @IsOptional()
  @IsInt()
  subject_id?: number;

  @ApiProperty({ type: [StudentMarkEntryDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => StudentMarkEntryDto)
  entries: StudentMarkEntryDto[];
}

export class StudentPunchDto {
  @ApiProperty({ example: 1 })
  @IsInt()
  student_id: number;

  @ApiPropertyOptional({ example: '2026-11-23T09:05:00+05:30', description: 'Defaults to now' })
  @IsOptional()
  @IsDateString()
  at?: string;
}

export class DecideRecordsDto {
  @ApiProperty({ type: [Number], example: [1, 2] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsInt({ each: true })
  record_ids: number[];

  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject';
}

export class QueryPendingDto {
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() section_id?: number;
  @ApiPropertyOptional({ example: '2026-11-23' }) @IsOptional() @IsDateString() date?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

export interface StudentSummary {
  present: number;
  absent: number;
  half_day: number;
  leave: number;
  late: number;
  early_departure: number;
  marked_days: number;
  percentage: number | null;
}

@Injectable()
export class StudentAttendanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly notifications: AttendanceNotificationService,
    private readonly engine: AttendanceEngineService,
    private readonly settings: AttendanceSettingsService,
    private readonly calendar: AttendanceCalendarService,
    private readonly scope: AttendanceScopeService,
  ) {}

  /** A section by id; on a platform sign-in a section of a branch the person does not reach is not found. */
  private async requireSection(actor: AttActor, sectionId: number) {
    const r = await this.scope.reachOf(actor);
    const section = await this.prisma.attendanceSection.findFirst({
      where: { AND: [{ section_id: sectionId, institute_id: actor.institute_id }, this.scope.section(r)] },
      include: { class: { include: { branch: true } } },
    });
    if (!section) throw new NotFoundException(`Section #${sectionId} not found`);
    return section;
  }

  private async requireSubject(instituteId: string, subjectId?: number) {
    if (!subjectId) return null;
    const subject = await this.prisma.attendanceSubject.findFirst({
      where: { subject_id: subjectId, institute_id: instituteId },
    });
    if (!subject) throw new NotFoundException(`Subject #${subjectId} not found`);
    if (!subject.is_active) throw new BusinessException('SUBJECT_INACTIVE', `Subject "${subject.name}" is inactive`);
    return subject;
  }

  /** Attendance can't be marked for a date that hasn't happened yet (institute-local). */
  private async assertNotFuture(instituteId: string, date: string) {
    const s = await this.settings.get(instituteId);
    const today = localParts(new Date(), s.timezone).date;
    if (date.slice(0, 10) > today) {
      throw new BusinessException('FUTURE_DATE', `Cannot mark attendance for a future date (${date.slice(0, 10)})`);
    }
  }

  // ── Sheet (class / section / subject-wise register) ────────────────────────

  async sheet(actor: AttActor, sectionId: number, date: string, subjectId?: number) {
    const instituteId = actor.institute_id;
    const section = await this.requireSection(actor, sectionId);
    const subject = await this.requireSubject(instituteId, subjectId);
    const day = toDateOnly(date);
    const settings = await this.settings.get(instituteId);

    const students = await this.prisma.attendanceStudent.findMany({
      where: { institute_id: instituteId, section_id: sectionId, status: 'active' },
      orderBy: [{ roll_no: 'asc' }, { name: 'asc' }],
      select: { student_id: true, name: true, roll_no: true, admission_no: true, guardian_phone: true },
    });
    const [records, leaveDays, calendar] = await Promise.all([
      this.prisma.attendanceStudentRecord.findMany({
        where: {
          institute_id: instituteId,
          section_id: sectionId,
          attendance_date: day,
          subject_key: subjectId ?? 0,
        },
      }),
      this.engine.approvedLeaveDays(instituteId, 'student', students.map((s) => s.student_id), day, day),
      this.calendar.classifyRange(instituteId, day, day, 'students'),
    ]);
    const byStudent = new Map(records.map((r) => [r.student_id, r]));
    const dayInfo = calendar.get(ymd(day))!;

    return {
      section: {
        section_id: section.section_id,
        name: section.name,
        class_id: section.class.class_id,
        class_name: section.class.name,
        branch_id: section.class.branch_id,
        branch_name: section.class.branch.name,
      },
      subject: subject ? { subject_id: subject.subject_id, name: subject.name } : null,
      date: ymd(day),
      day_kind: dayInfo.kind,
      holiday_name: dayInfo.holiday_name ?? null,
      require_approval: settings.require_approval,
      students: students.map((s) => ({
        ...s,
        on_approved_leave: leaveDays.get(s.student_id)?.has(ymd(day)) ?? false,
        record: byStudent.get(s.student_id) ?? null,
      })),
    };
  }

  // ── Manual marking ─────────────────────────────────────────────────────────

  async mark(actor: AttActor, dto: MarkStudentAttendanceDto) {
    const instituteId = actor.institute_id;
    const date = dto.date.slice(0, 10);
    await this.assertNotFuture(instituteId, date);
    const section = await this.requireSection(actor, dto.section_id);
    await this.scope.assertWritable(actor, section.class.branch_id);
    const subject = await this.requireSubject(instituteId, dto.subject_id);
    const day = toDateOnly(date);
    const subjectKey = subject?.subject_id ?? 0;

    const ids = dto.entries.map((e) => e.student_id);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('A student appears more than once in entries');
    const students = await this.prisma.attendanceStudent.findMany({
      where: { institute_id: instituteId, section_id: section.section_id, student_id: { in: ids } },
      select: { student_id: true, status: true, name: true },
    });
    const known = new Map(students.map((s) => [s.student_id, s]));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) {
      throw new BusinessException('STUDENT_NOT_IN_SECTION', `Students not found in this section: ${unknown.join(', ')}`, { student_ids: unknown });
    }

    const settings = await this.settings.get(instituteId);
    const approver = await this.engine.canApprove(actor, 'student');
    const needsApproval = settings.require_approval && !approver;
    const rule = this.settings.studentRule(settings);

    const existing = await this.prisma.attendanceStudentRecord.findMany({
      where: { institute_id: instituteId, attendance_date: day, subject_key: subjectKey, student_id: { in: ids } },
    });
    const existingBy = new Map(existing.map((r) => [r.student_id, r]));

    const skipped: Array<{ student_id: number; reason: string }> = [];
    const ops: Prisma.PrismaPromise<unknown>[] = [];
    let pending = 0;
    const now = new Date();

    for (const e of dto.entries) {
      const student = known.get(e.student_id)!;
      if (student.status !== 'active') {
        skipped.push({ student_id: e.student_id, reason: 'Student is inactive' });
        continue;
      }
      const prior = existingBy.get(e.student_id);
      if (needsApproval && prior && prior.approval_status === 'approved') {
        skipped.push({ student_id: e.student_id, reason: 'Already approved — submit a correction request instead' });
        continue;
      }
      const o = this.engine.manualOutcome(
        e.status,
        date,
        subject ? undefined : e.check_in_time,
        subject ? undefined : e.check_out_time,
        rule,
        settings.timezone,
      );
      const approval = needsApproval ? 'pending' : 'approved';
      if (needsApproval) pending++;
      const data = {
        status: e.status as AttendanceDayStatus,
        check_in_at: o.check_in_at,
        check_out_at: o.check_out_at,
        worked_minutes: o.worked_minutes,
        late_minutes: o.late_minutes,
        early_departure_minutes: o.early_departure_minutes,
        source: 'manual' as const,
        approval_status: approval as 'pending' | 'approved',
        remarks: e.remarks ?? null,
        marked_by: actor.eddva_user_id,
        approved_by: needsApproval ? null : actor.eddva_user_id,
        approved_at: needsApproval ? null : now,
      };
      ops.push(
        this.prisma.attendanceStudentRecord.upsert({
          where: {
            student_id_attendance_date_subject_key: { student_id: e.student_id, attendance_date: day, subject_key: subjectKey },
          },
          create: {
            institute_id: instituteId,
            student_id: e.student_id,
            section_id: section.section_id,
            subject_id: subject?.subject_id ?? null,
            subject_key: subjectKey,
            attendance_date: day,
            ...data,
          },
          update: data,
        }),
      );
    }

    if (ops.length) await this.prisma.$transaction(ops);

    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STUDENT_RECORD,
      entityId: `section:${section.section_id}:${date}`,
      action: 'mark',
      newStatus: needsApproval ? 'pending' : 'approved',
      metadata: { section_id: section.section_id, date, subject_id: subject?.subject_id ?? null, saved: ops.length, skipped: skipped.length },
    });
    if (pending > 0) {
      await this.notifications.notify({
        instituteId,
        entityType: ATTENDANCE_ENTITY.STUDENT_RECORD,
        entityId: section.section_id,
        eventType: 'student_attendance_pending_approval',
        message: `${pending} student attendance mark(s) for ${section.class.name} ${section.name} on ${date} await approval`,
      });
    }
    return { saved: ops.length, pending_approval: pending, skipped };
  }

  // ── Check-in / check-out (manual button) ───────────────────────────────────

  async punch(actor: AttActor, dto: StudentPunchDto) {
    const r = await this.scope.reachOf(actor);
    const student = await this.prisma.attendanceStudent.findFirst({
      where: { AND: [{ student_id: dto.student_id, institute_id: actor.institute_id }, this.scope.student(r)] },
      include: { section: { select: { class: { select: { branch_id: true } } } } },
    });
    if (!student) throw new NotFoundException(`Student #${dto.student_id} not found`);
    await this.scope.assertWritable(actor, student.section.class.branch_id);
    if (student.status !== 'active') throw new BusinessException('STUDENT_INACTIVE', 'Student is inactive');
    const at = dto.at ? new Date(dto.at) : new Date();
    if (at.getTime() > Date.now() + 5 * 60000) throw new BusinessException('FUTURE_TIME', 'Cannot record a time in the future');
    const result = await this.engine.studentPunch(actor.institute_id, student, at, 'manual');
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STUDENT_RECORD,
      entityId: String(result.record.record_id),
      action: result.action,
    });
    return { student: { student_id: student.student_id, name: student.name }, ...result };
  }

  // ── Approval workflow ──────────────────────────────────────────────────────

  async pending(actor: AttActor, q: QueryPendingDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceStudentRecordWhereInput = {
      institute_id: actor.institute_id,
      section: this.scope.section(r),
      approval_status: 'pending',
      ...(q.section_id ? { section_id: q.section_id } : {}),
      ...(q.date ? { attendance_date: toDateOnly(q.date) } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceStudentRecord.findMany({
        where,
        include: {
          student: { select: { student_id: true, name: true, roll_no: true, admission_no: true } },
          section: { select: { section_id: true, name: true, class: { select: { name: true } } } },
          subject: { select: { subject_id: true, name: true } },
        },
        orderBy: [{ attendance_date: 'desc' }, { section_id: 'asc' }],
        skip,
        take,
      }),
      this.prisma.attendanceStudentRecord.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  async decide(actor: AttActor, dto: DecideRecordsDto) {
    const r = await this.scope.reachOf(actor);
    const rows = await this.prisma.attendanceStudentRecord.findMany({
      where: { institute_id: actor.institute_id, section: this.scope.section(r), record_id: { in: dto.record_ids }, approval_status: 'pending' },
      select: { record_id: true, section: { select: { class: { select: { branch_id: true } } } } },
    });
    if (rows.length === 0) throw new BusinessException('NOTHING_TO_DECIDE', 'None of those records are pending');
    for (const branchId of new Set(rows.map((x) => x.section.class.branch_id))) await this.scope.assertWritable(actor, branchId);
    const approve = dto.action === 'approve';
    const result = await this.prisma.attendanceStudentRecord.updateMany({
      where: { institute_id: actor.institute_id, record_id: { in: rows.map((r) => r.record_id) }, approval_status: 'pending' },
      data: {
        approval_status: approve ? 'approved' : 'rejected',
        approved_by: actor.eddva_user_id,
        approved_at: new Date(),
      },
    });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.STUDENT_RECORD,
      entityId: 'bulk',
      action: dto.action,
      oldStatus: 'pending',
      newStatus: approve ? 'approved' : 'rejected',
      metadata: { record_ids: rows.map((r) => r.record_id) },
    });
    return { updated: result.count, skipped: dto.record_ids.length - result.count };
  }

  // ── Summaries ──────────────────────────────────────────────────────────────

  /**
   * Per-student counts over a date range from approved records, with approved
   * leave on working days (and no mark) counted as `leave`. Percentage excludes
   * leave from the denominator; late arrivals count as present.
   */
  async summarize(
    instituteId: string,
    studentIds: number[],
    from: Date,
    to: Date,
    subjectId?: number,
  ): Promise<Map<number, StudentSummary>> {
    const result = new Map<number, StudentSummary>();
    for (const id of studentIds) {
      result.set(id, { present: 0, absent: 0, half_day: 0, leave: 0, late: 0, early_departure: 0, marked_days: 0, percentage: null });
    }
    if (studentIds.length === 0) return result;

    const [records, leaveDays, calendar] = await Promise.all([
      this.prisma.attendanceStudentRecord.findMany({
        where: {
          institute_id: instituteId,
          student_id: { in: studentIds },
          attendance_date: { gte: from, lte: to },
          subject_key: subjectId ?? 0,
          approval_status: 'approved',
        },
        select: { student_id: true, attendance_date: true, status: true, late_minutes: true, early_departure_minutes: true },
      }),
      this.engine.approvedLeaveDays(instituteId, 'student', studentIds, from, to),
      this.calendar.classifyRange(instituteId, from, to, 'students'),
    ]);

    const marked = new Map<number, Set<string>>();
    for (const r of records) {
      const s = result.get(r.student_id)!;
      const key = ymd(r.attendance_date);
      (marked.get(r.student_id) ?? marked.set(r.student_id, new Set()).get(r.student_id)!).add(key);
      if (r.status === 'present') s.present++;
      else if (r.status === 'absent') s.absent++;
      else if (r.status === 'half_day') s.half_day++;
      else if (r.status === 'leave') s.leave++;
      else continue; // holiday / week_off rows carry no attendance weight
      s.marked_days++;
      if (r.late_minutes > 0) s.late++;
      if (r.early_departure_minutes > 0) s.early_departure++;
    }

    const today = localParts(new Date(), (await this.settings.get(instituteId)).timezone).date;
    for (const [studentId, days] of leaveDays) {
      const s = result.get(studentId);
      if (!s) continue;
      for (const d of days) {
        if (d > today) continue;
        if (calendar.get(d)?.kind !== 'working') continue;
        if (marked.get(studentId)?.has(d)) continue;
        s.leave++;
      }
    }
    for (const s of result.values()) s.percentage = attendancePercentage(s);
    return result;
  }

  async history(actor: AttActor, studentId: number, from: string, to: string) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const student = await this.prisma.attendanceStudent.findFirst({
      where: { AND: [{ student_id: studentId, institute_id: instituteId }, this.scope.student(r)] },
      include: {
        section: { select: { section_id: true, name: true, class: { select: { name: true, academic_year: true } } } },
      },
    });
    if (!student) throw new NotFoundException(`Student #${studentId} not found`);
    const f = toDateOnly(from);
    const t = toDateOnly(to);
    if (t < f) throw new BadRequestException('to cannot be before from');
    if (eachDay(f, t).length > 366) throw new BadRequestException('Date range cannot exceed 366 days');

    const [records, summary, leaveDays] = await Promise.all([
      this.prisma.attendanceStudentRecord.findMany({
        where: { institute_id: instituteId, student_id: studentId, attendance_date: { gte: f, lte: t } },
        include: { subject: { select: { subject_id: true, name: true } } },
        orderBy: [{ attendance_date: 'desc' }, { subject_key: 'asc' }],
      }),
      this.summarize(instituteId, [studentId], f, t),
      this.engine.approvedLeaveDays(instituteId, 'student', [studentId], f, t),
    ]);
    return {
      student: { student_id: student.student_id, name: student.name, admission_no: student.admission_no, section: student.section },
      from: ymd(f),
      to: ymd(t),
      summary: summary.get(studentId),
      approved_leave_dates: [...(leaveDays.get(studentId) ?? [])].sort(),
      records,
    };
  }

  /** Section-wise counts for one date. */
  async daily(actor: AttActor, date: string, q: { branch_id?: number; class_id?: number; section_id?: number }) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const day = toDateOnly(date);
    const sections = await this.prisma.attendanceSection.findMany({
      where: {
        AND: [this.scope.section(r)],
        institute_id: instituteId,
        ...(q.section_id ? { section_id: q.section_id } : {}),
        class: { ...(q.class_id ? { class_id: q.class_id } : {}), ...(q.branch_id ? { branch_id: q.branch_id } : {}) },
      },
      include: { class: { include: { branch: true } } },
      orderBy: [{ class_id: 'asc' }, { name: 'asc' }],
    });
    const sectionIds = sections.map((s) => s.section_id);
    const [totals, grouped, late] = await Promise.all([
      this.prisma.attendanceStudent.groupBy({
        by: ['section_id'],
        where: { institute_id: instituteId, section_id: { in: sectionIds }, status: 'active' },
        _count: { _all: true },
      }),
      this.prisma.attendanceStudentRecord.groupBy({
        by: ['section_id', 'status'],
        where: { institute_id: instituteId, section_id: { in: sectionIds }, attendance_date: day, subject_key: 0, approval_status: 'approved' },
        _count: { _all: true },
      }),
      this.prisma.attendanceStudentRecord.groupBy({
        by: ['section_id'],
        where: {
          institute_id: instituteId,
          section_id: { in: sectionIds },
          attendance_date: day,
          subject_key: 0,
          approval_status: 'approved',
          late_minutes: { gt: 0 },
        },
        _count: { _all: true },
      }),
    ]);
    const totalBy = new Map(totals.map((t) => [t.section_id, t._count._all]));
    const lateBy = new Map(late.map((t) => [t.section_id, t._count._all]));
    return {
      date: ymd(day),
      sections: sections.map((s) => {
        const counts = { present: 0, absent: 0, half_day: 0, leave: 0 };
        for (const g of grouped) {
          if (g.section_id === s.section_id && g.status in counts) counts[g.status as keyof typeof counts] = g._count._all;
        }
        const total = totalBy.get(s.section_id) ?? 0;
        const markedCount = counts.present + counts.absent + counts.half_day + counts.leave;
        return {
          section_id: s.section_id,
          section: s.name,
          class: s.class.name,
          branch: s.class.branch.name,
          total_students: total,
          ...counts,
          late: lateBy.get(s.section_id) ?? 0,
          unmarked: Math.max(0, total - markedCount),
          percentage: attendancePercentage(counts),
        };
      }),
    };
  }

  /** Monthly attendance percentage for every student in a section / class / branch. */
  async monthly(
    actor: AttActor,
    year: number,
    month: number,
    q: { branch_id?: number; class_id?: number; section_id?: number; subject_id?: number },
  ) {
    const instituteId = actor.institute_id;
    const r = await this.scope.reachOf(actor);
    const { from, to } = monthRange(year, month);
    const students = await this.prisma.attendanceStudent.findMany({
      where: {
        AND: [this.scope.student(r)],
        institute_id: instituteId,
        status: 'active',
        ...(q.section_id ? { section_id: q.section_id } : {}),
        ...(q.class_id || q.branch_id
          ? { section: { class: { ...(q.class_id ? { class_id: q.class_id } : {}), ...(q.branch_id ? { branch_id: q.branch_id } : {}) } } }
          : {}),
      },
      select: {
        student_id: true,
        name: true,
        roll_no: true,
        admission_no: true,
        section: { select: { name: true, class: { select: { name: true, branch: { select: { name: true } } } } } },
      },
      orderBy: [{ section_id: 'asc' }, { roll_no: 'asc' }, { name: 'asc' }],
    });
    const [summaries, settings, calendar] = await Promise.all([
      this.summarize(instituteId, students.map((s) => s.student_id), from, to, q.subject_id),
      this.settings.get(instituteId),
      this.calendar.classifyRange(instituteId, from, to, 'students'),
    ]);
    const threshold = Number(settings.low_attendance_threshold);
    const workingDays = [...calendar.values()].filter((d) => d.kind === 'working').length;
    return {
      year,
      month,
      working_days: workingDays,
      low_attendance_threshold: threshold,
      students: students.map((s) => {
        const sum = summaries.get(s.student_id)!;
        return {
          student_id: s.student_id,
          name: s.name,
          roll_no: s.roll_no,
          admission_no: s.admission_no,
          section: s.section.name,
          class: s.section.class.name,
          branch: s.section.class.branch.name,
          ...sum,
          below_threshold: sum.percentage !== null && sum.percentage < threshold,
        };
      }),
    };
  }
}

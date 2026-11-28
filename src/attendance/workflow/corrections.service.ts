import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceCorrectionStatus, AttendanceDayStatus, AttendancePersonType, Prisma } from '@prisma/client';
import { IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { AttendanceNotificationService } from '../common/attendance-notification.service';
import { AttendanceEngineService } from '../common/attendance-engine.service';
import { isAttendanceAdmin } from '../common/attendance-access.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import { AttendanceSettingsService } from '../setup/settings.service';
import { HHMM_PATTERN, localParts, localToInstant, toDateOnly } from '../common/attendance-time.util';

const STATUSES = ['present', 'absent', 'half_day', 'leave'] as const;

export class CreateCorrectionDto {
  @ApiProperty({ enum: AttendancePersonType, example: 'student' })
  @IsEnum(AttendancePersonType)
  person_type: AttendancePersonType;

  @ApiPropertyOptional({ example: 1 }) @IsOptional() @IsInt() student_id?: number;
  @ApiPropertyOptional({ example: 1 }) @IsOptional() @IsInt() employee_id?: number;

  @ApiProperty({ example: '2026-11-20' })
  @IsDateString()
  date: string;

  @ApiPropertyOptional({ example: 2, description: 'Subject-wise student attendance only' })
  @IsOptional()
  @IsInt()
  subject_id?: number;

  @ApiProperty({ enum: STATUSES, example: 'present' })
  @IsIn(STATUSES as unknown as string[])
  requested_status: 'present' | 'absent' | 'half_day' | 'leave';

  @ApiPropertyOptional({ example: '09:10' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'requested_check_in_time must be HH:mm' })
  requested_check_in_time?: string;

  @ApiPropertyOptional({ example: '15:00' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'requested_check_out_time must be HH:mm' })
  requested_check_out_time?: string;

  @ApiProperty({ example: 'Was present — marked absent by mistake' })
  @IsString()
  @MinLength(3)
  @MaxLength(300)
  reason: string;
}

export class DecideCorrectionDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject';

  @ApiPropertyOptional({ example: 'Verified with the class register' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class QueryCorrectionsDto {
  @ApiPropertyOptional({ enum: AttendancePersonType }) @IsOptional() @IsEnum(AttendancePersonType) person_type?: AttendancePersonType;
  @ApiPropertyOptional({ enum: AttendanceCorrectionStatus }) @IsOptional() @IsEnum(AttendanceCorrectionStatus) status?: AttendanceCorrectionStatus;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() student_id?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() employee_id?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

const INCLUDE = {
  student: { select: { student_id: true, name: true, admission_no: true, section: { select: { name: true, class: { select: { name: true } } } } } },
  employee: { select: { employee_id: true, name: true, employee_code: true } },
} satisfies Prisma.AttendanceCorrectionInclude;

@Injectable()
export class CorrectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly notifications: AttendanceNotificationService,
    private readonly engine: AttendanceEngineService,
    private readonly settings: AttendanceSettingsService,
    private readonly scope: AttendanceScopeService,
  ) {}

  async create(actor: AttActor, dto: CreateCorrectionDto) {
    const isStudent = dto.person_type === 'student';
    if (isStudent && (!dto.student_id || dto.employee_id)) throw new BadRequestException('A student correction needs student_id (and no employee_id)');
    if (!isStudent && (!dto.employee_id || dto.student_id)) throw new BadRequestException('An employee correction needs employee_id (and no student_id)');
    if (!isStudent && dto.subject_id) throw new BadRequestException('subject_id applies to student corrections only');

    const date = dto.date.slice(0, 10);
    const s = await this.settings.get(actor.institute_id);
    if (date > localParts(new Date(), s.timezone).date) {
      throw new BusinessException('FUTURE_DATE', 'Cannot request a correction for a future date');
    }

    let name: string;
    const r = await this.scope.reachOf(actor);
    if (isStudent) {
      const st = await this.prisma.attendanceStudent.findFirst({
        where: { AND: [{ student_id: dto.student_id, institute_id: actor.institute_id }, this.scope.student(r)] },
        include: { section: { select: { class: { select: { branch_id: true } } } } },
      });
      if (!st) throw new NotFoundException(`Student #${dto.student_id} not found`);
      await this.scope.assertWritable(actor, st.section.class.branch_id);
      name = st.name;
      if (dto.subject_id) {
        const sub = await this.prisma.attendanceSubject.findFirst({ where: { subject_id: dto.subject_id, institute_id: actor.institute_id } });
        if (!sub) throw new NotFoundException(`Subject #${dto.subject_id} not found`);
      }
    } else {
      const em = await this.prisma.attendanceEmployee.findFirst({
        where: { AND: [{ employee_id: dto.employee_id, institute_id: actor.institute_id }, this.scope.employee(r)] },
      });
      if (!em) throw new NotFoundException(`Employee #${dto.employee_id} not found`);
      await this.scope.assertWritable(actor, em.branch_id);
      name = em.name;
    }

    const dup = await this.prisma.attendanceCorrection.findFirst({
      where: {
        institute_id: actor.institute_id,
        status: 'pending',
        attendance_date: toDateOnly(date),
        subject_key: dto.subject_id ?? 0,
        ...(isStudent ? { student_id: dto.student_id } : { employee_id: dto.employee_id }),
      },
    });
    if (dup) {
      throw new BusinessException('CORRECTION_ALREADY_PENDING', `A correction (#${dup.correction_id}) for ${name} on ${date} is already pending`, { correction_id: dup.correction_id }, 409);
    }

    const row = await this.prisma.attendanceCorrection.create({
      data: {
        institute_id: actor.institute_id,
        person_type: dto.person_type,
        student_id: dto.student_id ?? null,
        employee_id: dto.employee_id ?? null,
        attendance_date: toDateOnly(date),
        subject_key: dto.subject_id ?? 0,
        requested_status: dto.requested_status as AttendanceDayStatus,
        requested_check_in: dto.requested_check_in_time ? localToInstant(date, dto.requested_check_in_time, s.timezone) : null,
        requested_check_out: dto.requested_check_out_time ? localToInstant(date, dto.requested_check_out_time, s.timezone) : null,
        reason: dto.reason,
        requested_by: actor.eddva_user_id,
      },
      include: INCLUDE,
    });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.CORRECTION, entityId: String(row.correction_id), action: 'request', newStatus: 'pending' });
    await this.notifications.notify({
      instituteId: actor.institute_id,
      entityType: ATTENDANCE_ENTITY.CORRECTION,
      entityId: row.correction_id,
      eventType: 'correction_requested',
      message: `Attendance correction requested for ${name} on ${date}: ${dto.requested_status}`,
    });
    return row;
  }

  async list(actor: AttActor, q: QueryCorrectionsDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceCorrectionWhereInput = {
      AND: [this.scope.person(r)],
      institute_id: actor.institute_id,
      ...(q.person_type ? { person_type: q.person_type } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.student_id ? { student_id: q.student_id } : {}),
      ...(q.employee_id ? { employee_id: q.employee_id } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceCorrection.findMany({ where, include: INCLUDE, orderBy: { created_at: 'desc' }, skip, take }),
      this.prisma.attendanceCorrection.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  /**
   * Approving applies the requested values to the attendance record (creating it
   * if the day was never marked). Maker-checker: unless they are an institute
   * admin, a user cannot approve a correction they requested themselves.
   */
  async decide(actor: AttActor, id: number, dto: DecideCorrectionDto) {
    const r = await this.scope.reachOf(actor);
    const c = await this.prisma.attendanceCorrection.findFirst({
      where: { AND: [{ correction_id: id, institute_id: actor.institute_id }, this.scope.person(r)] },
      include: {
        student: { select: { section: { select: { class: { select: { branch_id: true } } } } } },
        employee: { select: { branch_id: true } },
      },
    });
    if (!c) throw new NotFoundException(`Correction #${id} not found`);
    await this.scope.assertWritable(actor, c.student?.section.class.branch_id ?? c.employee?.branch_id ?? null);
    if (c.status !== 'pending') {
      throw new BusinessException('CORRECTION_NOT_PENDING', `Correction #${id} is already ${c.status}`, undefined, 409);
    }
    if (c.requested_by === actor.eddva_user_id && !isAttendanceAdmin(actor)) {
      throw new ForbiddenException('You cannot approve a correction you requested yourself');
    }

    const approve = dto.action === 'approve';
    const settings = await this.settings.get(actor.institute_id);
    const date = c.attendance_date.toISOString().slice(0, 10);
    const timeOf = (d: Date | null) => {
      if (!d) return undefined;
      const p = localParts(d, settings.timezone);
      return `${String(Math.floor(p.minutes / 60)).padStart(2, '0')}:${String(p.minutes % 60).padStart(2, '0')}`;
    };

    const result = await this.prisma.$transaction(async (tx) => {
      let applied_record_id: number | null = null;
      if (approve) {
        const now = new Date();
        const remarks = `Correction #${id}: ${c.reason}`.slice(0, 200);
        if (c.person_type === 'student') {
          const student = await tx.attendanceStudent.findUniqueOrThrow({ where: { student_id: c.student_id! } });
          const o = this.engine.manualOutcome(
            c.requested_status,
            date,
            c.subject_key === 0 ? timeOf(c.requested_check_in) : undefined,
            c.subject_key === 0 ? timeOf(c.requested_check_out) : undefined,
            this.settings.studentRule(settings),
            settings.timezone,
          );
          const data = {
            status: c.requested_status,
            check_in_at: o.check_in_at,
            check_out_at: o.check_out_at,
            worked_minutes: o.worked_minutes,
            late_minutes: o.late_minutes,
            early_departure_minutes: o.early_departure_minutes,
            source: 'correction' as const,
            approval_status: 'approved' as const,
            remarks,
            marked_by: c.requested_by,
            approved_by: actor.eddva_user_id,
            approved_at: now,
          };
          const rec = await tx.attendanceStudentRecord.upsert({
            where: {
              student_id_attendance_date_subject_key: { student_id: c.student_id!, attendance_date: c.attendance_date, subject_key: c.subject_key },
            },
            create: {
              institute_id: actor.institute_id,
              student_id: c.student_id!,
              section_id: student.section_id,
              subject_id: c.subject_key === 0 ? null : c.subject_key,
              subject_key: c.subject_key,
              attendance_date: c.attendance_date,
              ...data,
            },
            update: data,
          });
          applied_record_id = rec.record_id;
        } else {
          const shift = await this.engine.resolveShift(actor.institute_id, c.employee_id!, c.attendance_date);
          const o = this.engine.manualOutcome(
            c.requested_status,
            date,
            timeOf(c.requested_check_in),
            timeOf(c.requested_check_out),
            shift.rule,
            settings.timezone,
          );
          const data = {
            shift_id: shift.shift_id,
            status: c.requested_status,
            check_in_at: o.check_in_at,
            check_out_at: o.check_out_at,
            worked_minutes: o.worked_minutes,
            late_minutes: o.late_minutes,
            early_departure_minutes: o.early_departure_minutes,
            overtime_minutes: o.overtime_minutes,
            source: 'correction' as const,
            approval_status: 'approved' as const,
            remarks,
            marked_by: c.requested_by,
            approved_by: actor.eddva_user_id,
            approved_at: now,
          };
          const rec = await tx.attendanceStaffRecord.upsert({
            where: { employee_id_attendance_date: { employee_id: c.employee_id!, attendance_date: c.attendance_date } },
            create: { institute_id: actor.institute_id, employee_id: c.employee_id!, attendance_date: c.attendance_date, ...data },
            update: data,
          });
          applied_record_id = rec.record_id;
        }
      }
      return tx.attendanceCorrection.update({
        where: { correction_id: id },
        data: {
          status: approve ? 'approved' : 'rejected',
          decided_by: actor.eddva_user_id,
          decided_at: new Date(),
          decision_note: dto.note,
          applied_record_id,
        },
        include: INCLUDE,
      });
    });

    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.CORRECTION,
      entityId: String(id),
      action: dto.action,
      oldStatus: 'pending',
      newStatus: result.status,
      reason: dto.note,
    });
    await this.notifications.notify({
      instituteId: actor.institute_id,
      entityType: ATTENDANCE_ENTITY.CORRECTION,
      entityId: id,
      eventType: `correction_${result.status}`,
      message: `Attendance correction #${id} for ${date} was ${result.status}`,
    }, c.requested_by);
    return result;
  }
}

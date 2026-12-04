import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceLeaveStatus, AttendancePersonType, Prisma } from '@prisma/client';
import { IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, MaxLength, Matches } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { AttendanceNotificationService } from '../common/attendance-notification.service';
import { AttendanceAccessService } from '../common/attendance-access.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import { buildMeta, parsePagination } from '../common/pagination.util';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import { daysBetweenInclusive, toDateOnly } from '../common/attendance-time.util';
import { LINK_PREFIX, leaveLinkEnabled } from '../../staff/leave-applications/leave-attendance-link.service';

export class CreateLeaveDto {
  @ApiProperty({ enum: AttendancePersonType, example: 'student' })
  @IsEnum(AttendancePersonType)
  person_type: AttendancePersonType;

  @ApiPropertyOptional({ example: 1, description: 'Required when person_type is student' })
  @IsOptional()
  @IsInt()
  student_id?: number;

  @ApiPropertyOptional({ example: 1, description: 'Required when person_type is employee' })
  @IsOptional()
  @IsInt()
  employee_id?: number;

  @ApiProperty({ example: '2026-11-24' })
  @IsDateString()
  from_date: string;

  @ApiProperty({ example: '2026-11-25' })
  @IsDateString()
  to_date: string;

  @ApiPropertyOptional({ example: 'Medical' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export class DecideLeaveDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject';

  @ApiPropertyOptional({ example: 'Medical certificate seen' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string;
}

export class LeaveCalendarDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM' })
  month: string;

  @IsOptional()
  @IsIn(['student', 'employee'])
  person_type?: 'student' | 'employee';
}

export class QueryLeavesDto {
  @ApiPropertyOptional({ enum: AttendancePersonType }) @IsOptional() @IsEnum(AttendancePersonType) person_type?: AttendancePersonType;
  @ApiPropertyOptional({ enum: AttendanceLeaveStatus }) @IsOptional() @IsEnum(AttendanceLeaveStatus) status?: AttendanceLeaveStatus;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() student_id?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() employee_id?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() page?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() limit?: number;
}

const LEAVE_INCLUDE = {
  student: { select: { student_id: true, name: true, admission_no: true, section: { select: { name: true, class: { select: { name: true } } } } } },
  employee: { select: { employee_id: true, name: true, employee_code: true, employee_type: true } },
} satisfies Prisma.AttendanceLeaveInclude;

@Injectable()
export class LeavesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly notifications: AttendanceNotificationService,
    private readonly access: AttendanceAccessService,
    private readonly scope: AttendanceScopeService,
  ) {}

  /** The branch of the person a leave is about (the class of a student, the branch of an employee). */
  private branchOf(row: {
    student?: { section: { class: { branch_id: number } } } | null;
    employee?: { branch_id: number } | null;
  }): number | null {
    return row.student?.section.class.branch_id ?? row.employee?.branch_id ?? null;
  }

  async create(actor: AttActor, dto: CreateLeaveDto) {
    const isStudent = dto.person_type === 'student';
    if (!isStudent && leaveLinkEnabled()) {
      throw new BusinessException('LEAVE_IN_STAFF_HR', 'Employee leave is applied for and approved in Staff & HR.', undefined, 409);
    }
    if (isStudent && (!dto.student_id || dto.employee_id)) throw new BadRequestException('A student leave needs student_id (and no employee_id)');
    if (!isStudent && (!dto.employee_id || dto.student_id)) throw new BadRequestException('An employee leave needs employee_id (and no student_id)');

    const from = toDateOnly(dto.from_date);
    const to = toDateOnly(dto.to_date);
    if (to < from) throw new BadRequestException('to_date cannot be before from_date');
    if (daysBetweenInclusive(from, to) > 120) throw new BadRequestException('A leave cannot span more than 120 days');

    let personName: string;
    const r = await this.scope.reachOf(actor);
    if (isStudent) {
      const s = await this.prisma.attendanceStudent.findFirst({
        where: { AND: [{ student_id: dto.student_id, institute_id: actor.institute_id }, this.scope.student(r)] },
        include: { section: { select: { class: { select: { branch_id: true } } } } },
      });
      if (!s) throw new NotFoundException(`Student #${dto.student_id} not found`);
      await this.scope.assertWritable(actor, s.section.class.branch_id);
      personName = s.name;
    } else {
      const e = await this.prisma.attendanceEmployee.findFirst({
        where: { AND: [{ employee_id: dto.employee_id, institute_id: actor.institute_id }, this.scope.employee(r)] },
      });
      if (!e) throw new NotFoundException(`Employee #${dto.employee_id} not found`);
      await this.scope.assertWritable(actor, e.branch_id);
      personName = e.name;
    }

    const overlap = await this.prisma.attendanceLeave.findFirst({
      where: {
        institute_id: actor.institute_id,
        status: { in: ['pending', 'approved'] },
        from_date: { lte: to },
        to_date: { gte: from },
        ...(isStudent ? { student_id: dto.student_id } : { employee_id: dto.employee_id }),
      },
    });
    if (overlap) {
      throw new BusinessException(
        'LEAVE_DATES_OVERLAP',
        `${personName} already has a ${overlap.status} leave (#${overlap.leave_id}) covering part of these dates`,
        { conflicting_leave_id: overlap.leave_id },
        409,
      );
    }

    const row = await this.prisma.attendanceLeave.create({
      data: {
        institute_id: actor.institute_id,
        person_type: dto.person_type,
        student_id: dto.student_id ?? null,
        employee_id: dto.employee_id ?? null,
        from_date: from,
        to_date: to,
        reason: dto.reason,
        applied_by: actor.eddva_user_id,
      },
      include: LEAVE_INCLUDE,
    });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.LEAVE, entityId: String(row.leave_id), action: 'apply', newStatus: 'pending' });
    await this.notifications.notify({
      instituteId: actor.institute_id,
      entityType: ATTENDANCE_ENTITY.LEAVE,
      entityId: row.leave_id,
      eventType: 'leave_requested',
      message: `${personName} — leave requested ${dto.from_date.slice(0, 10)} to ${dto.to_date.slice(0, 10)}`,
    });
    return row;
  }

  async list(actor: AttActor, q: QueryLeavesDto) {
    const { skip, take, page, limit } = parsePagination(q);
    const r = await this.scope.reachOf(actor);
    const where: Prisma.AttendanceLeaveWhereInput = {
      AND: [this.scope.person(r)],
      institute_id: actor.institute_id,
      ...(q.person_type ? { person_type: q.person_type } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.student_id ? { student_id: q.student_id } : {}),
      ...(q.employee_id ? { employee_id: q.employee_id } : {}),
    };
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.attendanceLeave.findMany({ where, include: LEAVE_INCLUDE, orderBy: { created_at: 'desc' }, skip, take }),
      this.prisma.attendanceLeave.count({ where }),
    ]);
    return { data: rows, pagination: buildMeta(total, page, limit) };
  }

  /** One month, day by day: who is on approved leave or waiting for a decision. Same reach as the list. */
  async calendar(actor: AttActor, q: LeaveCalendarDto) {
    const r = await this.scope.reachOf(actor);
    const [year, month] = q.month.split('-').map(Number);
    const first = new Date(Date.UTC(year, month - 1, 1));
    const last = new Date(Date.UTC(year, month, 0));
    const rows = await this.prisma.attendanceLeave.findMany({
      where: {
        AND: [this.scope.person(r)],
        institute_id: actor.institute_id,
        status: { in: ['approved', 'pending'] },
        from_date: { lte: last },
        to_date: { gte: first },
        ...(q.person_type ? { person_type: q.person_type } : {}),
      },
      include: { student: { select: { name: true } }, employee: { select: { name: true } } },
      orderBy: { from_date: 'asc' },
      take: 2000,
    });
    const days = new Map<string, { leave_id: number; name: string; person_type: string; status: string; reason: string | null }[]>();
    for (const leave of rows) {
      for (let t = Math.max(leave.from_date.getTime(), first.getTime()); t <= Math.min(leave.to_date.getTime(), last.getTime()); t += 86_400_000) {
        const day = new Date(t).toISOString().slice(0, 10);
        if (!days.has(day)) days.set(day, []);
        days.get(day)!.push({
          leave_id: leave.leave_id, name: leave.student?.name ?? leave.employee?.name ?? 'Unknown',
          person_type: leave.person_type, status: leave.status, reason: leave.reason,
        });
      }
    }
    return { month: q.month, days: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, entries]) => ({ date, entries })) };
  }

  /** A leave by id. On a platform sign-in a leave of a person in a branch the caller does not reach is not found. */
  private async getOwned(actor: AttActor, id: number) {
    const r = await this.scope.reachOf(actor);
    const row = await this.prisma.attendanceLeave.findFirst({
      where: { AND: [{ leave_id: id, institute_id: actor.institute_id }, this.scope.person(r)] },
      include: {
        student: { select: { section: { select: { class: { select: { branch_id: true } } } } } },
        employee: { select: { branch_id: true } },
      },
    });
    if (!row) throw new NotFoundException(`Leave #${id} not found`);
    return row;
  }

  async decide(actor: AttActor, id: number, dto: DecideLeaveDto) {
    const leave = await this.getOwned(actor, id);
    await this.scope.assertWritable(actor, this.branchOf(leave));
    if (leave.status !== 'pending') {
      throw new BusinessException('LEAVE_NOT_PENDING', `Leave #${id} is already ${leave.status}`, undefined, 409);
    }
    const approve = dto.action === 'approve';
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.attendanceLeave.update({
        where: { leave_id: id },
        data: { status: approve ? 'approved' : 'rejected', decided_by: actor.eddva_user_id, decided_at: new Date(), decision_note: dto.note },
        include: LEAVE_INCLUDE,
      });
      // Days already marked absent inside an approved leave become approved leave.
      if (approve) {
        if (leave.person_type === 'student') {
          await tx.attendanceStudentRecord.updateMany({
            where: {
              student_id: leave.student_id!,
              subject_key: 0,
              status: 'absent',
              attendance_date: { gte: leave.from_date, lte: leave.to_date },
            },
            data: { status: 'leave', remarks: `Approved leave #${id}` },
          });
        } else {
          await tx.attendanceStaffRecord.updateMany({
            where: { employee_id: leave.employee_id!, status: 'absent', attendance_date: { gte: leave.from_date, lte: leave.to_date } },
            data: { status: 'leave', remarks: `Approved leave #${id}` },
          });
        }
      }
      return row;
    });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.LEAVE,
      entityId: String(id),
      action: dto.action,
      oldStatus: 'pending',
      newStatus: updated.status,
      reason: dto.note,
    });
    return updated;
  }

  /** A pending leave can be withdrawn by anyone who may file leave; an approved one only by an approver. */
  async cancel(actor: AttActor, id: number) {
    const leave = await this.getOwned(actor, id);
    await this.scope.assertWritable(actor, this.branchOf(leave));
    if (leaveLinkEnabled() && leave.decision_note?.startsWith(LINK_PREFIX)) {
      throw new BusinessException('LEAVE_IN_STAFF_HR', 'This leave comes from Staff & HR: cancel it there.', undefined, 409);
    }
    if (leave.status !== 'pending' && leave.status !== 'approved') {
      throw new BusinessException('LEAVE_NOT_CANCELLABLE', `Leave #${id} is already ${leave.status}`, undefined, 409);
    }
    if (leave.status === 'approved' && !(await this.access.hasPermission(actor, 'leaves', 'approve'))) {
      throw new ForbiddenException('Only an approver can cancel an approved leave');
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.attendanceLeave.update({
        where: { leave_id: id },
        data: { status: 'cancelled', decided_by: actor.eddva_user_id, decided_at: new Date() },
        include: LEAVE_INCLUDE,
      });
      // Undo the absent → leave conversion that approving this leave made.
      if (leave.status === 'approved') {
        const marker = `Approved leave #${id}`;
        if (leave.person_type === 'student') {
          await tx.attendanceStudentRecord.updateMany({
            where: { student_id: leave.student_id!, subject_key: 0, status: 'leave', remarks: marker },
            data: { status: 'absent', remarks: `Leave #${id} cancelled` },
          });
        } else {
          await tx.attendanceStaffRecord.updateMany({
            where: { employee_id: leave.employee_id!, status: 'leave', remarks: marker },
            data: { status: 'absent', remarks: `Leave #${id} cancelled` },
          });
        }
      }
      return updated;
    });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.LEAVE,
      entityId: String(id),
      action: 'cancel',
      oldStatus: leave.status,
      newStatus: 'cancelled',
    });
    return row;
  }
}

import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { BusinessException } from '../common/business-exception';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import type { AttActor } from '../common/att-actor';
import { AttendanceScopeService } from '../common/attendance-scope.service';
import { HHMM_PATTERN, addDays, toDateOnly } from '../common/attendance-time.util';

export class CreateShiftDto {
  @ApiProperty({ example: 'General Shift' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name: string;

  @ApiProperty({ example: '09:00' })
  @Matches(HHMM_PATTERN, { message: 'start_time must be HH:mm' })
  start_time: string;

  @ApiProperty({ example: '17:00', description: 'An end time at or before the start time means an overnight shift' })
  @Matches(HHMM_PATTERN, { message: 'end_time must be HH:mm' })
  end_time: string;

  @ApiPropertyOptional({ example: 10 }) @IsOptional() @IsInt() @Min(0) @Max(240) late_grace_minutes?: number;
  @ApiPropertyOptional({ example: 10 }) @IsOptional() @IsInt() @Min(0) @Max(240) early_grace_minutes?: number;
  @ApiPropertyOptional({ example: 420, description: 'Worked at least this long → present' }) @IsOptional() @IsInt() @Min(1) @Max(1440) full_day_min_minutes?: number;
  @ApiPropertyOptional({ example: 210, description: 'Worked at least this long → half day' }) @IsOptional() @IsInt() @Min(0) @Max(1440) half_day_min_minutes?: number;
  @ApiPropertyOptional({ example: 30, description: 'Minutes past shift end before overtime counts' }) @IsOptional() @IsInt() @Min(0) @Max(720) overtime_after_minutes?: number;
  @ApiPropertyOptional({ example: true }) @IsOptional() @IsBoolean() is_active?: boolean;
}
export class UpdateShiftDto extends PartialType(CreateShiftDto) {}

export class AssignShiftDto {
  @ApiProperty({ type: [Number], example: [1, 2] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @IsInt({ each: true })
  employee_ids: number[];

  @ApiProperty({ example: 1 })
  @IsInt()
  shift_id: number;

  @ApiProperty({ example: '2026-12-01' })
  @IsDateString()
  effective_from: string;

  @ApiPropertyOptional({ example: '2027-03-31' })
  @IsOptional()
  @IsDateString()
  effective_to?: string;
}

@Injectable()
export class ShiftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
    private readonly scope: AttendanceScopeService,
  ) {}

  list(instituteId: string) {
    return this.prisma.attendanceShift.findMany({
      where: { institute_id: instituteId },
      include: { _count: { select: { assignments: true } } },
      orderBy: { name: 'asc' },
    });
  }

  private assertRules(s: { full_day_min_minutes?: number; half_day_min_minutes?: number }) {
    if (s.full_day_min_minutes !== undefined && s.half_day_min_minutes !== undefined && s.half_day_min_minutes > s.full_day_min_minutes) {
      throw new BadRequestException('Half-day minimum cannot exceed the full-day minimum');
    }
  }

  async create(actor: AttendancePlatformUser, dto: CreateShiftDto) {
    this.assertRules({
      full_day_min_minutes: dto.full_day_min_minutes ?? 420,
      half_day_min_minutes: dto.half_day_min_minutes ?? 210,
    });
    try {
      const row = await this.prisma.attendanceShift.create({ data: { institute_id: actor.institute_id, ...dto } });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SHIFT, entityId: String(row.shift_id), action: 'create' });
      return row;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`A shift named "${dto.name}" already exists`);
      }
      throw e;
    }
  }

  async get(instituteId: string, id: number) {
    const row = await this.prisma.attendanceShift.findFirst({ where: { shift_id: id, institute_id: instituteId } });
    if (!row) throw new NotFoundException(`Shift #${id} not found`);
    return row;
  }

  async update(actor: AttendancePlatformUser, id: number, dto: UpdateShiftDto) {
    const cur = await this.get(actor.institute_id, id);
    this.assertRules({
      full_day_min_minutes: dto.full_day_min_minutes ?? cur.full_day_min_minutes,
      half_day_min_minutes: dto.half_day_min_minutes ?? cur.half_day_min_minutes,
    });
    try {
      const row = await this.prisma.attendanceShift.update({ where: { shift_id: id }, data: dto });
      await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SHIFT, entityId: String(id), action: 'update' });
      return row;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`A shift named "${dto.name}" already exists`);
      }
      throw e;
    }
  }

  async remove(actor: AttendancePlatformUser, id: number) {
    await this.get(actor.institute_id, id);
    const [assignments, records] = await Promise.all([
      this.prisma.attendanceShiftAssignment.count({ where: { shift_id: id } }),
      this.prisma.attendanceStaffRecord.count({ where: { shift_id: id } }),
    ]);
    if (assignments + records > 0) {
      throw new BusinessException('SHIFT_IN_USE', 'This shift is assigned or has attendance history — deactivate it instead', { assignments, records }, 409);
    }
    await this.prisma.attendanceShift.delete({ where: { shift_id: id } });
    await this.audit.log(actor, { entityType: ATTENDANCE_ENTITY.SHIFT, entityId: String(id), action: 'delete' });
    return { deleted: true };
  }

  async listAssignments(actor: AttActor, employeeId?: number) {
    const r = await this.scope.reachOf(actor);
    return this.prisma.attendanceShiftAssignment.findMany({
      where: { AND: [{ institute_id: actor.institute_id, ...(employeeId ? { employee_id: employeeId } : {}) }, { employee: this.scope.employee(r) }] },
      include: {
        shift: { select: { shift_id: true, name: true, start_time: true, end_time: true } },
        employee: { select: { employee_id: true, name: true, employee_code: true } },
      },
      orderBy: [{ employee_id: 'asc' }, { effective_from: 'desc' }],
    });
  }

  /**
   * Assigns a shift from a date. An assignment already running at that date is
   * ended the day before; one that would start on/after it is superseded and removed,
   * so an employee never has two shifts on the same day.
   */
  async assign(actor: AttActor, dto: AssignShiftDto) {
    const shift = await this.get(actor.institute_id, dto.shift_id);
    if (!shift.is_active) throw new BusinessException('SHIFT_INACTIVE', `Shift "${shift.name}" is inactive`);
    const from = toDateOnly(dto.effective_from);
    const to = dto.effective_to ? toDateOnly(dto.effective_to) : null;
    if (to && to < from) throw new BadRequestException('effective_to cannot be before effective_from');

    const ids = [...new Set(dto.employee_ids)];
    const r = await this.scope.reachOf(actor);
    const employees = await this.prisma.attendanceEmployee.findMany({
      where: { AND: [{ institute_id: actor.institute_id, employee_id: { in: ids } }, this.scope.employee(r)] },
      select: { employee_id: true, branch_id: true },
    });
    for (const branchId of new Set(employees.map((e) => e.branch_id))) await this.scope.assertWritable(actor, branchId);
    const found = new Set(employees.map((e) => e.employee_id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) throw new NotFoundException(`Employees not found: ${missing.join(', ')}`);

    await this.prisma.$transaction(async (tx) => {
      for (const employee_id of ids) {
        const overlapping = await tx.attendanceShiftAssignment.findMany({
          where: {
            employee_id,
            OR: [{ effective_to: null }, { effective_to: { gte: from } }],
            ...(to ? { effective_from: { lte: to } } : {}),
          },
        });
        for (const o of overlapping) {
          if (o.effective_from < from) {
            await tx.attendanceShiftAssignment.update({ where: { assignment_id: o.assignment_id }, data: { effective_to: addDays(from, -1) } });
          } else {
            await tx.attendanceShiftAssignment.delete({ where: { assignment_id: o.assignment_id } });
          }
        }
        await tx.attendanceShiftAssignment.create({
          data: {
            institute_id: actor.institute_id,
            employee_id,
            shift_id: shift.shift_id,
            effective_from: from,
            effective_to: to,
            created_by: actor.eddva_user_id,
          },
        });
      }
    });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.SHIFT_ASSIGNMENT,
      entityId: String(shift.shift_id),
      action: 'assign',
      metadata: { employee_ids: ids, effective_from: dto.effective_from, effective_to: dto.effective_to ?? null },
    });
    return { assigned: ids.length };
  }
}

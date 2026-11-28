import { BadRequestException, Injectable } from '@nestjs/common';
import { AttendanceSetting, Prisma } from '@prisma/client';
import { IsBoolean, IsInt, IsNumber, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { HHMM_PATTERN, hhmmToMinutes, isValidTimezone } from '../common/attendance-time.util';
import { DayRule } from '../common/attendance-time.util';

export class UpdateAttendanceSettingsDto {
  @ApiPropertyOptional({ example: 'Asia/Kolkata' })
  @IsOptional()
  @IsString()
  timezone?: string;

  @ApiPropertyOptional({ example: '09:00' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'student_start_time must be HH:mm' })
  student_start_time?: string;

  @ApiPropertyOptional({ example: '15:00' })
  @IsOptional()
  @Matches(HHMM_PATTERN, { message: 'student_end_time must be HH:mm' })
  student_end_time?: string;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(240)
  student_late_grace_minutes?: number;

  @ApiPropertyOptional({ example: 15 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(240)
  student_early_grace_minutes?: number;

  @ApiPropertyOptional({ example: 300 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  student_full_day_min_minutes?: number;

  @ApiPropertyOptional({ example: 150 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1440)
  student_half_day_min_minutes?: number;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  require_approval?: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  auto_mark_absent?: boolean;

  @ApiPropertyOptional({ example: 75 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100)
  low_attendance_threshold?: number;

  @ApiPropertyOptional({ example: 15, description: 'A biometric device silent for longer than this shows as offline' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1440)
  device_offline_after_minutes?: number;
}

@Injectable()
export class AttendanceSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
  ) {}

  /** The institute's settings row, created with defaults on first use. */
  async get(instituteId: string): Promise<AttendanceSetting> {
    const existing = await this.prisma.attendanceSetting.findUnique({ where: { institute_id: instituteId } });
    if (existing) return existing;
    try {
      return await this.prisma.attendanceSetting.create({ data: { institute_id: instituteId } });
    } catch (e) {
      // Two requests raced to create the first row (Prisma's upsert is not atomic) — the other one won.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        return this.prisma.attendanceSetting.findUniqueOrThrow({ where: { institute_id: instituteId } });
      }
      throw e;
    }
  }

  async update(actor: AttendancePlatformUser, dto: UpdateAttendanceSettingsDto) {
    const current = await this.get(actor.institute_id);
    if (dto.timezone !== undefined && !isValidTimezone(dto.timezone)) {
      throw new BadRequestException(`Unknown timezone "${dto.timezone}"`);
    }
    const merged = { ...current, ...stripUndefined(dto) };
    if (merged.student_half_day_min_minutes > merged.student_full_day_min_minutes) {
      throw new BadRequestException('Half-day minimum cannot exceed the full-day minimum');
    }
    hhmmToMinutes(merged.student_start_time);
    hhmmToMinutes(merged.student_end_time);

    const updated = await this.prisma.attendanceSetting.update({
      where: { institute_id: actor.institute_id },
      data: stripUndefined(dto),
    });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.SETTINGS,
      entityId: String(updated.setting_id),
      action: 'update',
      metadata: { changes: stripUndefined(dto) },
    });
    return updated;
  }

  /** The student day rule derived from settings (used by manual check-in/out, QR and biometric). */
  studentRule(s: AttendanceSetting): DayRule {
    return {
      start: s.student_start_time,
      end: s.student_end_time,
      lateGraceMinutes: s.student_late_grace_minutes,
      earlyGraceMinutes: s.student_early_grace_minutes,
      fullDayMinMinutes: s.student_full_day_min_minutes,
      halfDayMinMinutes: s.student_half_day_min_minutes,
    };
  }
}

function stripUndefined<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

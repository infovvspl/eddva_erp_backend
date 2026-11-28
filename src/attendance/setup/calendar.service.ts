import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AttendanceHolidayScope, Prisma } from '@prisma/client';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PrismaService } from '../../prisma/prisma.service';
import { AttendanceAuditService } from '../common/attendance-audit.service';
import { ATTENDANCE_ENTITY } from '../common/attendance-entities';
import { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { toDateOnly, ymd, weekOfMonth } from '../common/attendance-time.util';

export type DayKind = 'working' | 'holiday' | 'week_off';
export type CalendarScope = 'students' | 'staff';

export class WorkingDayDto {
  @ApiProperty({ example: 6, description: '0 = Sunday … 6 = Saturday' })
  @IsInt()
  @Min(0)
  @Max(6)
  day_of_week: number;

  @ApiProperty({ example: true })
  @IsBoolean()
  is_working: boolean;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  half_day?: boolean;

  @ApiPropertyOptional({ example: [2, 4], description: 'Weeks of the month (1-5) on which this day is off' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(5, { each: true })
  off_weeks?: number[];
}

export class SetWorkingDaysDto {
  @ApiProperty({ type: [WorkingDayDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => WorkingDayDto)
  days: WorkingDayDto[];
}

export class CreateHolidayDto {
  @ApiProperty({ example: '2026-11-14' })
  @IsDateString()
  holiday_date: string;

  @ApiProperty({ example: "Children's Day" })
  @IsString()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional({ enum: AttendanceHolidayScope, example: 'all' })
  @IsOptional()
  @IsEnum(AttendanceHolidayScope)
  scope?: AttendanceHolidayScope;
}

export interface WorkingDayConfig {
  day_of_week: number;
  is_working: boolean;
  half_day: boolean;
  off_weeks: number[];
}

/** Sunday off, every other day working — used until an institute configures its own pattern. */
const DEFAULT_PATTERN: WorkingDayConfig[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({
  day_of_week: d,
  is_working: d !== 0,
  half_day: false,
  off_weeks: [],
}));

@Injectable()
export class AttendanceCalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AttendanceAuditService,
  ) {}

  async getWorkingDays(instituteId: string): Promise<WorkingDayConfig[]> {
    const rows = await this.prisma.attendanceWorkingDay.findMany({ where: { institute_id: instituteId } });
    const byDay = new Map(rows.map((r) => [r.day_of_week, r]));
    return DEFAULT_PATTERN.map((d) => {
      const r = byDay.get(d.day_of_week);
      return r
        ? { day_of_week: r.day_of_week, is_working: r.is_working, half_day: r.half_day, off_weeks: r.off_weeks }
        : d;
    });
  }

  async setWorkingDays(actor: AttendancePlatformUser, dto: SetWorkingDaysDto) {
    const seen = new Set<number>();
    for (const d of dto.days) {
      if (seen.has(d.day_of_week)) throw new BadRequestException(`day_of_week ${d.day_of_week} listed twice`);
      seen.add(d.day_of_week);
    }
    await this.prisma.$transaction(
      dto.days.map((d) =>
        this.prisma.attendanceWorkingDay.upsert({
          where: { institute_id_day_of_week: { institute_id: actor.institute_id, day_of_week: d.day_of_week } },
          create: {
            institute_id: actor.institute_id,
            day_of_week: d.day_of_week,
            is_working: d.is_working,
            half_day: d.half_day ?? false,
            off_weeks: d.off_weeks ?? [],
          },
          update: { is_working: d.is_working, half_day: d.half_day ?? false, off_weeks: d.off_weeks ?? [] },
        }),
      ),
    );
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.WORKING_DAYS,
      entityId: actor.institute_id,
      action: 'update',
      metadata: { days: dto.days },
    });
    return this.getWorkingDays(actor.institute_id);
  }

  listHolidays(instituteId: string, year?: number) {
    const where: Prisma.AttendanceHolidayWhereInput = { institute_id: instituteId };
    if (year) {
      where.holiday_date = {
        gte: new Date(Date.UTC(year, 0, 1)),
        lte: new Date(Date.UTC(year, 11, 31)),
      };
    }
    return this.prisma.attendanceHoliday.findMany({ where, orderBy: { holiday_date: 'asc' } });
  }

  async createHoliday(actor: AttendancePlatformUser, dto: CreateHolidayDto) {
    const scope = dto.scope ?? 'all';
    try {
      const h = await this.prisma.attendanceHoliday.create({
        data: {
          institute_id: actor.institute_id,
          holiday_date: toDateOnly(dto.holiday_date),
          name: dto.name,
          scope,
        },
      });
      await this.audit.log(actor, {
        entityType: ATTENDANCE_ENTITY.HOLIDAY,
        entityId: String(h.holiday_id),
        action: 'create',
      });
      return h;
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new ConflictException(`A ${scope} holiday already exists on ${dto.holiday_date.slice(0, 10)}`);
      }
      throw e;
    }
  }

  async deleteHoliday(actor: AttendancePlatformUser, id: number) {
    const h = await this.prisma.attendanceHoliday.findFirst({
      where: { holiday_id: id, institute_id: actor.institute_id },
    });
    if (!h) throw new NotFoundException(`Holiday #${id} not found`);
    await this.prisma.attendanceHoliday.delete({ where: { holiday_id: id } });
    await this.audit.log(actor, {
      entityType: ATTENDANCE_ENTITY.HOLIDAY,
      entityId: String(id),
      action: 'delete',
    });
    return { deleted: true };
  }

  /**
   * Classifies each date in [from, to] for a scope. Used by reports, the staff
   * monthly summary and the auto-absent sweep so every part of the module agrees
   * on what a "working day" is.
   */
  async classifyRange(
    instituteId: string,
    from: Date,
    to: Date,
    scope: CalendarScope,
  ): Promise<Map<string, { kind: DayKind; half_day: boolean; holiday_name?: string }>> {
    const [pattern, holidays] = await Promise.all([
      this.getWorkingDays(instituteId),
      this.prisma.attendanceHoliday.findMany({
        where: {
          institute_id: instituteId,
          holiday_date: { gte: from, lte: to },
          scope: { in: ['all', scope === 'students' ? 'students' : 'staff'] },
        },
      }),
    ]);
    const holidayByDate = new Map(holidays.map((h) => [ymd(h.holiday_date), h.name]));
    const result = new Map<string, { kind: DayKind; half_day: boolean; holiday_name?: string }>();
    for (let t = from.getTime(); t <= to.getTime(); t += 24 * 60 * 60 * 1000) {
      const d = new Date(t);
      const key = ymd(d);
      const holidayName = holidayByDate.get(key);
      if (holidayName) {
        result.set(key, { kind: 'holiday', half_day: false, holiday_name: holidayName });
        continue;
      }
      const cfg = pattern[d.getUTCDay()];
      const off = !cfg.is_working || cfg.off_weeks.includes(weekOfMonth(d));
      result.set(key, { kind: off ? 'week_off' : 'working', half_day: !off && cfg.half_day });
    }
    return result;
  }
}

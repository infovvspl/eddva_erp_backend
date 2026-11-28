import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsDateString, IsOptional, IsString, MinLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { ScopeQueryDto } from '../common/scope.dto';
import { localParts } from '../common/attendance-time.util';
import { AttendanceSettingsService } from '../setup/settings.service';
import {
  DecideRecordsDto,
  MarkStudentAttendanceDto,
  QueryPendingDto,
  StudentAttendanceService,
  StudentPunchDto,
} from './student-attendance.service';
import { QrScanService } from './qr-scan.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

export class QrScanDto {
  @ApiProperty({ example: 'ATT-3f9c…' })
  @IsString()
  @MinLength(8)
  token: string;

  @ApiPropertyOptional({ example: '2026-11-23T09:05:00+05:30', description: 'Defaults to now' })
  @IsOptional()
  @IsDateString()
  at?: string;
}

@ApiTags('Attendance / Student Attendance')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/student-attendance')
export class StudentAttendanceController {
  constructor(
    private readonly svc: StudentAttendanceService,
    private readonly settings: AttendanceSettingsService,
  ) {}

  /** Defaults a missing date/month to "today" in the institute's timezone. */
  private async today(instituteId: string): Promise<string> {
    const s = await this.settings.get(instituteId);
    return localParts(new Date(), s.timezone).date;
  }

  @Get('sheet')
  @RequirePermission({ resource: 'student_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Class/section register for a date (add subject_id for subject-wise)' })
  async sheet(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: ScopeQueryDto) {
    if (!q.section_id) throw new BadRequestException('section_id is required');
    return this.svc.sheet(actor, q.section_id, q.date ?? (await this.today(actor.institute_id)), q.subject_id);
  }

  @Post('mark')
  @RequirePermission({ resource: 'student_attendance', action: 'mark' })
  @RequirePlatformPermission('erp.attendance.student_attendance.mark', { scope: 'branch', anyBranch: true })
  @ApiOperation({
    summary: 'Mark a section register (daily or subject-wise). With the approval workflow on, marks by non-approvers stay pending.',
  })
  mark(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: MarkStudentAttendanceDto) {
    return this.svc.mark(actor, dto);
  }

  @Post('punch')
  @RequirePermission({ resource: 'student_attendance', action: 'mark' })
  @RequirePlatformPermission('erp.attendance.student_attendance.mark', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Record a manual check-in / check-out for one student (first punch in, later punch out)' })
  punch(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: StudentPunchDto) {
    return this.svc.punch(actor, dto);
  }

  @Get('pending')
  @RequirePermission({ resource: 'student_attendance', action: 'approve' })
  @RequirePlatformPermission('erp.attendance.student_attendance.approve', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Marks awaiting approval' })
  pending(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryPendingDto) {
    return this.svc.pending(actor, q);
  }

  @Post('decide')
  @RequirePermission({ resource: 'student_attendance', action: 'approve' })
  @RequirePlatformPermission('erp.attendance.student_attendance.approve', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Approve or reject pending marks in bulk' })
  decide(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: DecideRecordsDto) {
    return this.svc.decide(actor, dto);
  }

  @Get('daily')
  @RequirePermission({ resource: 'student_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Section-wise counts for a date (defaults to today)' })
  async daily(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: ScopeQueryDto) {
    return this.svc.daily(actor, q.date ?? (await this.today(actor.institute_id)), q);
  }

  @Get('monthly')
  @RequirePermission({ resource: 'student_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Monthly attendance percentage per student (defaults to the current month)' })
  async monthly(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: ScopeQueryDto) {
    let { year, month } = q;
    if (!year || !month) {
      const [y, m] = (await this.today(actor.institute_id)).split('-').map(Number);
      year = year ?? y;
      month = month ?? m;
    }
    return this.svc.monthly(actor, year, month, q);
  }

  @Get('students/:id/history')
  @RequirePermission({ resource: 'student_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.student_attendance.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: "A student's attendance history with summary (defaults to the current month)" })
  async history(
    @AttendanceUser() actor: AttendancePlatformUser,
    @Param('id', ParseIntPipe) id: number,
    @Query() q: ScopeQueryDto,
  ) {
    const today = await this.today(actor.institute_id);
    const from = q.from ?? `${today.slice(0, 8)}01`;
    return this.svc.history(actor, id, from, q.to ?? today);
  }
}

@ApiTags('Attendance / QR Attendance')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/qr')
export class QrAttendanceController {
  constructor(private readonly qr: QrScanService) {}

  @Post('scan')
  @RequirePermission({ resource: 'qr_attendance', action: 'scan' })
  @RequirePlatformPermission('erp.attendance.student_attendance.mark', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Scan a student QR code: first scan of the day checks in, a later scan checks out' })
  scan(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: QrScanDto) {
    return this.qr.scan(actor, dto.token, dto.at);
  }
}

import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { ScopeQueryDto, StaffScopeQueryDto } from '../common/scope.dto';
import { localParts } from '../common/attendance-time.util';
import { AttendanceSettingsService } from '../setup/settings.service';
import { DecideRecordsDto } from '../student-attendance/student-attendance.service';
import {
  MarkStaffAttendanceDto,
  QueryStaffPendingDto,
  StaffAttendanceService,
  StaffPunchDto,
} from './staff-attendance.service';
import { AssignShiftDto, CreateShiftDto, ShiftsService, UpdateShiftDto } from './shifts.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Attendance / Staff Attendance')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/staff-attendance')
export class StaffAttendanceController {
  constructor(
    private readonly svc: StaffAttendanceService,
    private readonly settings: AttendanceSettingsService,
  ) {}

  private async today(instituteId: string): Promise<string> {
    const s = await this.settings.get(instituteId);
    return localParts(new Date(), s.timezone).date;
  }

  @Get('sheet')
  @RequirePermission({ resource: 'staff_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Employee / teacher register for a date (defaults to today)' })
  async sheet(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: StaffScopeQueryDto) {
    return this.svc.sheet(actor, q.date ?? (await this.today(actor.institute_id)), q);
  }

  @Post('mark')
  @RequirePermission({ resource: 'staff_attendance', action: 'mark' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.mark', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Mark staff attendance manually (with optional in/out times for late, early and overtime)' })
  mark(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: MarkStaffAttendanceDto) {
    return this.svc.mark(actor, dto);
  }

  @Post('punch')
  @RequirePermission({ resource: 'staff_attendance', action: 'mark' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.mark', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Manual check-in / check-out (first punch in, later punch out)' })
  punch(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: StaffPunchDto) {
    return this.svc.punch(actor, dto);
  }

  @Get('pending')
  @RequirePermission({ resource: 'staff_attendance', action: 'approve' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.approve', { scope: 'branch', anyBranch: true })
  pending(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryStaffPendingDto) {
    return this.svc.pending(actor, q);
  }

  @Post('decide')
  @RequirePermission({ resource: 'staff_attendance', action: 'approve' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.approve', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Approve or reject pending staff marks in bulk' })
  decide(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: DecideRecordsDto) {
    return this.svc.decide(actor, dto.record_ids, dto.action);
  }

  @Get('daily')
  @RequirePermission({ resource: 'staff_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.view', { scope: 'branch', anyBranch: true })
  async daily(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: StaffScopeQueryDto) {
    return this.svc.daily(actor, q.date ?? (await this.today(actor.institute_id)), q);
  }

  @Get('monthly-summary')
  @RequirePermission({ resource: 'staff_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Monthly attendance summary per employee (defaults to the current month)' })
  async monthly(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: StaffScopeQueryDto) {
    let { year, month } = q;
    if (!year || !month) {
      const [y, m] = (await this.today(actor.institute_id)).split('-').map(Number);
      year = year ?? y;
      month = month ?? m;
    }
    return this.svc.monthlySummary(actor, year, month, q);
  }

  @Get('employees/:id/history')
  @RequirePermission({ resource: 'staff_attendance', action: 'read' })
  @RequirePlatformPermission('erp.attendance.staff_attendance.view', { scope: 'branch', anyBranch: true })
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

@ApiTags('Attendance / Shifts')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/shifts')
export class ShiftsController {
  constructor(private readonly svc: ShiftsService) {}

  @Get()
  @RequirePermission({ resource: 'shifts', action: 'read' })
  @RequirePlatformPermission('erp.attendance.shift.view', { scope: 'branch', anyBranch: true })
  list(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.list(actor.institute_id);
  }

  @Post()
  @RequirePermission({ resource: 'shifts', action: 'create' })
  @RequirePlatformPermission('erp.attendance.shift.manage', { scope: 'all' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateShiftDto) {
    return this.svc.create(actor, dto);
  }

  @Get('assignments')
  @RequirePermission({ resource: 'shifts', action: 'read' })
  @RequirePlatformPermission('erp.attendance.shift.view', { scope: 'branch', anyBranch: true })
  assignments(@AttendanceUser() actor: AttendancePlatformUser, @Query('employee_id') employeeId?: string) {
    if (employeeId !== undefined && Number.isNaN(Number(employeeId))) throw new BadRequestException('employee_id must be a number');
    return this.svc.listAssignments(actor, employeeId ? Number(employeeId) : undefined);
  }

  @Post('assign')
  @RequirePermission({ resource: 'shifts', action: 'assign' })
  @RequirePlatformPermission('erp.attendance.shift.assign', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Assign a shift to employees from a date (ends their previous shift the day before)' })
  assign(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: AssignShiftDto) {
    return this.svc.assign(actor, dto);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'shifts', action: 'update' })
  @RequirePlatformPermission('erp.attendance.shift.manage', { scope: 'all' })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateShiftDto) {
    return this.svc.update(actor, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'shifts', action: 'delete' })
  @RequirePlatformPermission('erp.attendance.shift.manage', { scope: 'all' })
  remove(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.remove(actor, id);
  }
}

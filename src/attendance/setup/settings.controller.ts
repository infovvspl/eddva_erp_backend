import { Controller, Delete, Get, Patch, Post, Put, Body, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { AttendanceSettingsService, UpdateAttendanceSettingsDto } from './settings.service';
import { AttendanceCalendarService, CreateHolidayDto, SetWorkingDaysDto } from './calendar.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

@ApiTags('Attendance / Settings')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/settings')
export class SettingsController {
  constructor(private readonly svc: AttendanceSettingsService) {}

  @Get()
  @RequirePermission({ resource: 'settings', action: 'read' })
  @RequirePlatformPermission('erp.attendance.settings.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Get attendance settings (defaults are created on first use)' })
  get(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.get(actor.institute_id);
  }

  @Patch()
  @RequirePermission({ resource: 'settings', action: 'update' })
  @RequirePlatformPermission('erp.attendance.settings.manage', { scope: 'all' })
  @ApiOperation({ summary: 'Update school-day timings, late/half-day rules and the approval workflow switch' })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: UpdateAttendanceSettingsDto) {
    return this.svc.update(actor, dto);
  }
}

@ApiTags('Attendance / Working Days & Holidays')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/calendar')
export class CalendarController {
  constructor(private readonly svc: AttendanceCalendarService) {}

  @Get('working-days')
  @RequirePermission({ resource: 'calendar', action: 'read' })
  @RequirePlatformPermission('erp.attendance.settings.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Weekly working-day pattern (Sunday off until configured)' })
  workingDays(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.getWorkingDays(actor.institute_id);
  }

  @Put('working-days')
  @RequirePermission({ resource: 'calendar', action: 'update' })
  @RequirePlatformPermission('erp.attendance.settings.manage', { scope: 'all' })
  @ApiOperation({ summary: 'Set the weekly working-day pattern' })
  setWorkingDays(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: SetWorkingDaysDto) {
    return this.svc.setWorkingDays(actor, dto);
  }

  @Get('holidays')
  @RequirePermission({ resource: 'calendar', action: 'read' })
  @RequirePlatformPermission('erp.attendance.settings.view', { scope: 'branch', anyBranch: true })
  holidays(@AttendanceUser() actor: AttendancePlatformUser, @Query('year') year?: string) {
    return this.svc.listHolidays(actor.institute_id, year ? Number(year) : undefined);
  }

  @Post('holidays')
  @RequirePermission({ resource: 'calendar', action: 'update' })
  @RequirePlatformPermission('erp.attendance.settings.manage', { scope: 'all' })
  createHoliday(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateHolidayDto) {
    return this.svc.createHoliday(actor, dto);
  }

  @Delete('holidays/:id')
  @RequirePermission({ resource: 'calendar', action: 'update' })
  @RequirePlatformPermission('erp.attendance.settings.manage', { scope: 'all' })
  deleteHoliday(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteHoliday(actor, id);
  }
}

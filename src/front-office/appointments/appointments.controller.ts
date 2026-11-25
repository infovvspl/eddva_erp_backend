import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { FrontOfficeJwtGuard } from '../auth/front-office-jwt.guard';
import { FrontOfficeInstituteAdminViewOnlyGuard } from '../auth/front-office-institute-admin-view-only.guard';
import { FrontOfficePermissionsGuard } from '../auth/front-office-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { FrontOfficeUser } from '../auth/front-office-user.decorator';
import type { FoActor } from '../common/fo-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { FrontOfficeAccessService } from '../common/front-office-access.service';
import { AppointmentsService } from './appointments.service';
import { CreateAppointmentDto } from './dto/create-appointment.dto';
import { UpdateAppointmentDto } from './dto/update-appointment.dto';
import { RescheduleAppointmentDto } from './dto/reschedule-appointment.dto';
import { CancelAppointmentDto, CompleteAppointmentDto } from './dto/cancel-appointment.dto';

@ApiTags('Front Office / Appointments')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/appointments')
export class AppointmentsController {
  constructor(
    private readonly appointmentsService: AppointmentsService,
    private readonly access: FrontOfficeAccessService,
  ) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'create' })
  @ApiOperation({ summary: 'Create an appointment (server-side conflict check, concurrency-safe)' })
  create(@Body() dto: CreateAppointmentDto, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.create(user.institute_id, dto, user.eddva_user_id, user);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: 'List/search/filter appointments' })
  @ApiQuery({ name: 'date_from', required: false })
  @ApiQuery({ name: 'date_to', required: false })
  @ApiQuery({ name: 'host_employee_id', required: false })
  @ApiQuery({ name: 'department_id', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'visitor_id', required: false })
  @ApiQuery({ name: 'phone', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  async findAll(
    @FrontOfficeUser() user: FoActor,
    @Query('date_from') dateFrom?: string,
    @Query('date_to') dateTo?: string,
    @Query('host_employee_id') hostEmployeeId?: string,
    @Query('department_id') departmentId?: string,
    @Query('status') status?: string,
    @Query('visitor_id') visitorId?: string,
    @Query('phone') phone?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const scope = await this.access.resolveScope(user);
    return this.appointmentsService.findAll(user.institute_id, 
      {
        date_from: dateFrom,
        date_to: dateTo,
        host_employee_id: hostEmployeeId ? Number(hostEmployeeId) : undefined,
        department_id: departmentId ? Number(departmentId) : undefined,
        status,
        visitor_id: visitorId ? Number(visitorId) : undefined,
        phone,
        page: page ? Number(page) : undefined,
        limit: limit ? Number(limit) : undefined,
      },
      this.access.hostScopedWhere(scope), user);
  }

  @Get('today')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: "Today's appointments" })
  async today(@FrontOfficeUser() user: FoActor) {
    const scope = await this.access.resolveScope(user);
    return this.appointmentsService.today(user.institute_id, this.access.hostScopedWhere(scope), user);
  }

  @Get('upcoming')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: 'Upcoming appointments (default next 7 days)' })
  @ApiQuery({ name: 'days', required: false })
  async upcoming(@FrontOfficeUser() user: FoActor, @Query('days') days?: string) {
    const scope = await this.access.resolveScope(user);
    return this.appointmentsService.upcoming(user.institute_id, days ? Number(days) : undefined, this.access.hostScopedWhere(scope), user);
  }

  @Get('availability')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: 'Open time windows for a host on a given date' })
  @ApiQuery({ name: 'host_employee_id', example: 1 })
  @ApiQuery({ name: 'date', example: '2026-09-01' })
  getAvailableSlots(@FrontOfficeUser() user: FoActor, @Query('host_employee_id') hostEmployeeId: string, @Query('date') date: string) {
    return this.appointmentsService.getAvailableSlots(user.institute_id, Number(hostEmployeeId), date, user);
  }

  @Get('conflicts')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: 'Dry-run conflict check for a candidate slot, without booking it' })
  @ApiQuery({ name: 'host_employee_id', example: 1 })
  @ApiQuery({ name: 'date', example: '2026-09-01' })
  @ApiQuery({ name: 'start_time', example: '10:00' })
  @ApiQuery({ name: 'end_time', example: '10:30' })
  @ApiQuery({ name: 'exclude_appointment_id', required: false })
  checkConflicts(
    @FrontOfficeUser() user: FoActor,
    @Query('host_employee_id') hostEmployeeId: string,
    @Query('date') date: string,
    @Query('start_time') startTime: string,
    @Query('end_time') endTime: string,
    @Query('exclude_appointment_id') excludeAppointmentId?: string,
  ) {
    return this.appointmentsService.checkConflicts(user.institute_id, {
      host_employee_id: Number(hostEmployeeId),
      date,
      start_time: startTime,
      end_time: endTime,
      exclude_appointment_id: excludeAppointmentId ? Number(excludeAppointmentId) : undefined,
    }, user);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: 'Get appointment details' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.appointmentsService.findOne(user.institute_id, id, user);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'update' })
  @ApiOperation({ summary: 'Update appointment details (visitor/purpose — not date/time/host, use reschedule for that)' })
  @ApiParam({ name: 'id', example: 1 })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateAppointmentDto, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.update(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Post(':id/confirm')
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'update' })
  @ApiOperation({ summary: 'Confirm a scheduled appointment' })
  @ApiParam({ name: 'id', example: 1 })
  confirm(@Param('id', ParseIntPipe) id: number, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.confirm(user.institute_id, id, user.eddva_user_id, user);
  }

  @Post(':id/cancel')
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'update' })
  @ApiOperation({ summary: 'Cancel an appointment' })
  @ApiParam({ name: 'id', example: 1 })
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: CancelAppointmentDto, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.cancel(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Post(':id/complete')
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'update' })
  @ApiOperation({ summary: 'Mark a confirmed appointment completed' })
  @ApiParam({ name: 'id', example: 1 })
  complete(@Param('id', ParseIntPipe) id: number, @Body() dto: CompleteAppointmentDto, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.complete(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Post(':id/no-show')
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'update' })
  @ApiOperation({ summary: 'Mark an appointment as a no-show' })
  @ApiParam({ name: 'id', example: 1 })
  noShow(@Param('id', ParseIntPipe) id: number, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.noShow(user.institute_id, id, user.eddva_user_id, user);
  }

  @Post(':id/reschedule')
  @RequirePlatformPermission('erp.front_office.appointment.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'update' })
  @ApiOperation({ summary: 'Reschedule an appointment — re-validates the new slot (concurrency-safe)' })
  @ApiParam({ name: 'id', example: 1 })
  reschedule(@Param('id', ParseIntPipe) id: number, @Body() dto: RescheduleAppointmentDto, @FrontOfficeUser() user: FoActor) {
    return this.appointmentsService.reschedule(user.institute_id, id, dto, user.eddva_user_id, user);
  }
}

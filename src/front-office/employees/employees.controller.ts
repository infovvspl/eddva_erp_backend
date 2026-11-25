import { Body, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { FrontOfficeJwtGuard } from '../auth/front-office-jwt.guard';
import { FrontOfficeInstituteAdminViewOnlyGuard } from '../auth/front-office-institute-admin-view-only.guard';
import { FrontOfficePermissionsGuard } from '../auth/front-office-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { FrontOfficeUser } from '../auth/front-office-user.decorator';
import type { FoActor } from '../common/fo-actor';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';
import { EmployeesService } from './employees.service';
import { CreateEmployeeDto } from './dto/create-employee.dto';
import { UpdateEmployeeDto } from './dto/update-employee.dto';
import { CreateAvailabilitySlotDto } from './dto/create-availability-slot.dto';

@ApiTags('Front Office / Employees')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(FrontOfficeJwtGuard, FrontOfficeInstituteAdminViewOnlyGuard, FrontOfficePermissionsGuard))
@Controller('api/front-office/employees')
export class EmployeesController {
  constructor(private readonly employeesService: EmployeesService) {}

  @Post()
  @RequirePlatformPermission('erp.front_office.employee.manage', { scope: 'branch', branchFrom: { body: 'branch_id' }, anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'create' })
  @ApiOperation({ summary: 'Create a Front Office employee' })
  create(@Body() dto: CreateEmployeeDto, @FrontOfficeUser() user: FoActor) {
    return this.employeesService.create(user.institute_id, dto, user.eddva_user_id, user);
  }

  @Get()
  @RequirePlatformPermission('erp.front_office.employee.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'read' })
  @ApiOperation({ summary: 'List/search/filter Front Office employees' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'department_id', required: false })
  @ApiQuery({ name: 'page', required: false })
  @ApiQuery({ name: 'limit', required: false })
  findAll(
    @FrontOfficeUser() user: FoActor,
    @Query('search') search?: string,
    @Query('department_id') departmentId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.employeesService.findAll(user.institute_id, {
      search,
      departmentId: departmentId ? Number(departmentId) : undefined,
      page: page ? Number(page) : undefined,
      limit: limit ? Number(limit) : undefined,
    }, user);
  }

  @Get('available')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: 'Find employees available for a given date/time window' })
  @ApiQuery({ name: 'date', example: '2026-09-01' })
  @ApiQuery({ name: 'start_time', example: '09:00' })
  @ApiQuery({ name: 'end_time', example: '09:30' })
  @ApiQuery({ name: 'department_id', required: false })
  findAvailable(
    @FrontOfficeUser() user: FoActor,
    @Query('date') date: string,
    @Query('start_time') start_time: string,
    @Query('end_time') end_time: string,
    @Query('department_id') departmentId?: string,
  ) {
    return this.employeesService.findAvailableEmployees(user.institute_id, {
      date,
      start_time,
      end_time,
      department_id: departmentId ? Number(departmentId) : undefined,
    }, user);
  }

  @Patch('availability/:slotId')
  @RequirePlatformPermission('erp.front_office.employee.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'update' })
  @ApiOperation({ summary: 'Update an employee availability slot' })
  @ApiParam({ name: 'slotId', example: 1 })
  updateAvailabilitySlot(@FrontOfficeUser() user: FoActor, @Param('slotId', ParseIntPipe) slotId: number, @Body() dto: Partial<CreateAvailabilitySlotDto>) {
    return this.employeesService.updateAvailabilitySlot(user.institute_id, slotId, dto, user);
  }

  @Delete('availability/:slotId')
  @RequirePlatformPermission('erp.front_office.employee.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'update' })
  @ApiOperation({ summary: 'Delete an employee availability slot' })
  @ApiParam({ name: 'slotId', example: 1 })
  deleteAvailabilitySlot(@FrontOfficeUser() user: FoActor, @Param('slotId', ParseIntPipe) slotId: number) {
    return this.employeesService.deleteAvailabilitySlot(user.institute_id, slotId, user);
  }

  @Get(':id')
  @RequirePlatformPermission('erp.front_office.employee.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'read' })
  @ApiOperation({ summary: 'Get a Front Office employee' })
  @ApiParam({ name: 'id', example: 1 })
  findOne(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number) {
    return this.employeesService.findOne(user.institute_id, id, user);
  }

  @Patch(':id')
  @RequirePlatformPermission('erp.front_office.employee.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'update' })
  @ApiOperation({ summary: 'Update a Front Office employee' })
  @ApiParam({ name: 'id', example: 1 })
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateEmployeeDto, @FrontOfficeUser() user: FoActor) {
    return this.employeesService.update(user.institute_id, id, dto, user.eddva_user_id, user);
  }

  @Get(':id/appointments')
  @RequirePlatformPermission('erp.front_office.appointment.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'appointments', action: 'read' })
  @ApiOperation({ summary: "Get an employee's appointments" })
  @ApiParam({ name: 'id', example: 1 })
  @ApiQuery({ name: 'from', required: false })
  @ApiQuery({ name: 'to', required: false })
  @ApiQuery({ name: 'status', required: false })
  getAppointments(
    @FrontOfficeUser() user: FoActor,
    @Param('id', ParseIntPipe) id: number,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('status') status?: string,
  ) {
    return this.employeesService.getAppointments(user.institute_id, id, { from, to, status }, user);
  }

  @Get(':id/availability')
  @RequirePlatformPermission('erp.front_office.employee.view', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'read' })
  @ApiOperation({ summary: "Get an employee's availability slots" })
  @ApiParam({ name: 'id', example: 1 })
  @ApiQuery({ name: 'date', required: false })
  getAvailability(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number, @Query('date') date?: string) {
    return this.employeesService.getAvailability(user.institute_id, id, date, user);
  }

  @Post(':id/availability')
  @RequirePlatformPermission('erp.front_office.employee.manage', { scope: 'branch', anyBranch: true })
  @RequirePermission({ resource: 'employees', action: 'update' })
  @ApiOperation({ summary: 'Add an availability slot for an employee' })
  @ApiParam({ name: 'id', example: 1 })
  createAvailability(@FrontOfficeUser() user: FoActor, @Param('id', ParseIntPipe) id: number, @Body() dto: CreateAvailabilitySlotDto) {
    return this.employeesService.createAvailabilitySlot(user.institute_id, id, dto, user);
  }
}

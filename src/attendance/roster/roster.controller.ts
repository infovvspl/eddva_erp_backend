import { Controller, Delete, Get, Patch, Post, Body, Param, ParseIntPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import {
  AttendanceRosterService,
  BulkCreateStudentsDto,
  CreateEmployeeDto,
  CreateStudentDto,
  QueryEmployeesDto,
  QueryStudentsDto,
  UpdateEmployeeDto,
  UpdateStudentDto,
} from './roster.service';

@ApiTags('Attendance / Student Roster')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard, AttendancePermissionsGuard)
@Controller('api/attendance/students')
export class StudentsController {
  constructor(private readonly svc: AttendanceRosterService) {}

  @Get()
  @RequirePermission({ resource: 'students', action: 'read' })
  @ApiOperation({ summary: 'List students, filterable by branch / class / section / status / search' })
  list(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryStudentsDto) {
    return this.svc.listStudents(actor.institute_id, q);
  }

  @Post('bulk')
  @RequirePermission({ resource: 'students', action: 'create' })
  @ApiOperation({ summary: 'Import up to 500 students; duplicates are reported, the rest are created' })
  bulk(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: BulkCreateStudentsDto) {
    return this.svc.bulkCreateStudents(actor, dto);
  }

  @Post()
  @RequirePermission({ resource: 'students', action: 'create' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateStudentDto) {
    return this.svc.createStudent(actor, dto);
  }

  @Get(':id')
  @RequirePermission({ resource: 'students', action: 'read' })
  @ApiParam({ name: 'id', example: 1 })
  get(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.getStudent(actor.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'students', action: 'update' })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateStudentDto) {
    return this.svc.updateStudent(actor, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'students', action: 'delete' })
  @ApiOperation({ summary: 'Delete a student — or deactivate one that already has attendance history' })
  remove(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteStudent(actor, id);
  }

  @Get(':id/qr')
  @RequirePermission({ resource: 'students', action: 'update' })
  @ApiOperation({ summary: "The student's QR code (token + SVG) for printing on an ID card" })
  qr(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.studentQr(actor.institute_id, id);
  }

  @Post(':id/qr/rotate')
  @RequirePermission({ resource: 'students', action: 'update' })
  @ApiOperation({ summary: 'Invalidate the old QR code and issue a new one (lost / shared card)' })
  rotateQr(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.rotateStudentQr(actor, id);
  }
}

@ApiTags('Attendance / Employee Roster')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard, AttendancePermissionsGuard)
@Controller('api/attendance/employees')
export class EmployeesController {
  constructor(private readonly svc: AttendanceRosterService) {}

  @Get()
  @RequirePermission({ resource: 'employees', action: 'read' })
  list(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryEmployeesDto) {
    return this.svc.listEmployees(actor.institute_id, q);
  }

  @Post()
  @RequirePermission({ resource: 'employees', action: 'create' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateEmployeeDto) {
    return this.svc.createEmployee(actor, dto);
  }

  @Get(':id')
  @RequirePermission({ resource: 'employees', action: 'read' })
  get(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.getEmployee(actor.institute_id, id);
  }

  @Patch(':id')
  @RequirePermission({ resource: 'employees', action: 'update' })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateEmployeeDto) {
    return this.svc.updateEmployee(actor, id, dto);
  }

  @Delete(':id')
  @RequirePermission({ resource: 'employees', action: 'delete' })
  @ApiOperation({ summary: 'Delete an employee — or deactivate one that already has attendance history' })
  remove(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.deleteEmployee(actor, id);
  }
}

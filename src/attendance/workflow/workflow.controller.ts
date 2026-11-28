import { Body, Controller, Get, Param, ParseIntPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { CreateLeaveDto, DecideLeaveDto, LeavesService, QueryLeavesDto } from './leaves.service';
import { CorrectionsService, CreateCorrectionDto, DecideCorrectionDto, QueryCorrectionsDto } from './corrections.service';

@ApiTags('Attendance / Leave Requests')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard, AttendancePermissionsGuard)
@Controller('api/attendance/leaves')
export class LeavesController {
  constructor(private readonly svc: LeavesService) {}

  @Get()
  @RequirePermission({ resource: 'leaves', action: 'read' })
  list(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryLeavesDto) {
    return this.svc.list(actor.institute_id, q);
  }

  @Post()
  @RequirePermission({ resource: 'leaves', action: 'create' })
  @ApiOperation({ summary: 'File a leave request for a student or employee' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateLeaveDto) {
    return this.svc.create(actor, dto);
  }

  @Patch(':id/decision')
  @RequirePermission({ resource: 'leaves', action: 'approve' })
  @ApiOperation({ summary: 'Approve or reject a pending leave (approval turns absent days in range into approved leave)' })
  decide(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecideLeaveDto) {
    return this.svc.decide(actor, id, dto);
  }

  @Patch(':id/cancel')
  @RequirePermission({ resource: 'leaves', action: 'create' })
  @ApiOperation({ summary: 'Cancel a pending leave (approved leave needs the approve permission)' })
  cancel(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.cancel(actor, id);
  }
}

@ApiTags('Attendance / Corrections')
@ApiBearerAuth()
@UseGuards(AttendanceJwtGuard, AttendancePermissionsGuard)
@Controller('api/attendance/corrections')
export class CorrectionsController {
  constructor(private readonly svc: CorrectionsService) {}

  @Get()
  @RequirePermission({ resource: 'corrections', action: 'read' })
  list(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryCorrectionsDto) {
    return this.svc.list(actor.institute_id, q);
  }

  @Post()
  @RequirePermission({ resource: 'corrections', action: 'create' })
  @ApiOperation({ summary: 'Request a correction to a student or employee attendance record' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateCorrectionDto) {
    return this.svc.create(actor, dto);
  }

  @Patch(':id/decision')
  @RequirePermission({ resource: 'corrections', action: 'approve' })
  @ApiOperation({ summary: 'Approve (applies the change to the record) or reject a pending correction' })
  decide(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: DecideCorrectionDto) {
    return this.svc.decide(actor, id, dto);
  }
}

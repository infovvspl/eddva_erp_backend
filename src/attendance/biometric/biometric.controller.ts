import {
  Body, CanActivate, Controller, Delete, ExecutionContext, Get, Injectable, Param, ParseIntPipe, Patch, Post, Query, Req, UnauthorizedException, UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AttendanceJwtGuard } from '../auth/attendance-jwt.guard';
import { AttendancePermissionsGuard } from '../auth/attendance-permissions.guard';
import { RequirePermission } from '../auth/require-permissions.decorator';
import { AttendanceUser } from '../auth/attendance-user.decorator';
import type { AttendancePlatformUser } from '../auth/attendance-auth.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  BiometricService,
  BulkMappingDto,
  CreateDeviceDto,
  IngestPunchesDto,
  QueryPunchesDto,
  QuerySyncLogsDto,
  UpdateDeviceDto,
  hashDeviceKey,
} from './biometric.service';
import { PlatformOrLegacyGuard } from '../../platform-auth/platform-or-legacy.guard';
import { RequirePlatformPermission } from '../../platform-auth/require-platform-permission';

interface DeviceRequest extends Request {
  attendanceDevice?: { device_id: number; institute_id: string };
}

/**
 * Authenticates a biometric device by its API key (`x-device-key` header).
 * Devices have no user session; the key identifies both the device and its institute,
 * so a device can only ever write punches for its own school.
 */
@Injectable()
export class BiometricDeviceGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<DeviceRequest>();
    const raw = req.headers['x-device-key'];
    const key = Array.isArray(raw) ? raw[0] : raw;
    if (!key) throw new UnauthorizedException('Missing x-device-key header');
    const device = await this.prisma.attendanceBiometricDevice.findUnique({ where: { key_hash: hashDeviceKey(key) } });
    if (!device || !device.is_active) throw new UnauthorizedException('Invalid or inactive device key');
    req.attendanceDevice = { device_id: device.device_id, institute_id: device.institute_id };
    return true;
  }
}

@ApiTags('Attendance / Biometric (device)')
@Controller('api/attendance/biometric')
export class BiometricIngestController {
  constructor(private readonly svc: BiometricService) {}

  @Post('punches')
  @UseGuards(BiometricDeviceGuard)
  @ApiHeader({ name: 'x-device-key', description: 'API key issued when the device was registered' })
  @ApiOperation({
    summary: 'Device push: upload a batch of punches (live or buffered offline)',
    description:
      'Safe to re-send: a punch already stored is counted as a duplicate, and a repeated batch_id replays the original result. ' +
      'Bad items are rejected individually (the rest still go through) and every batch is recorded in the sync log.',
  })
  ingest(@Req() req: DeviceRequest, @Body() dto: IngestPunchesDto) {
    return this.svc.ingest(req.attendanceDevice!, dto);
  }

  @Post('heartbeat')
  @UseGuards(BiometricDeviceGuard)
  @ApiHeader({ name: 'x-device-key', description: 'API key issued when the device was registered' })
  @ApiOperation({ summary: 'Device ping: marks the device online and returns the server time (for clock sync)' })
  heartbeat(@Req() req: DeviceRequest) {
    return this.svc.heartbeat(req.attendanceDevice!);
  }
}

@ApiTags('Attendance / Biometric')
@ApiBearerAuth()
@UseGuards(PlatformOrLegacyGuard(AttendanceJwtGuard, AttendancePermissionsGuard))
@Controller('api/attendance/biometric')
export class BiometricAdminController {
  constructor(private readonly svc: BiometricService) {}

  @Get('devices')
  @RequirePermission({ resource: 'biometric', action: 'read' })
  @RequirePlatformPermission('erp.attendance.biometric.view', { scope: 'branch', anyBranch: true })
  devices(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.listDevices(actor);
  }

  @Post('devices')
  @RequirePermission({ resource: 'biometric', action: 'manage' })
  @RequirePlatformPermission('erp.attendance.biometric.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Register a device. The response contains its API key — shown once.' })
  create(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: CreateDeviceDto) {
    return this.svc.createDevice(actor, dto);
  }

  @Patch('devices/:id')
  @RequirePermission({ resource: 'biometric', action: 'manage' })
  @RequirePlatformPermission('erp.attendance.biometric.manage', { scope: 'branch', anyBranch: true })
  update(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number, @Body() dto: UpdateDeviceDto) {
    return this.svc.updateDevice(actor, id, dto);
  }

  @Post('devices/:id/rotate-key')
  @RequirePermission({ resource: 'biometric', action: 'manage' })
  @RequirePlatformPermission('erp.attendance.biometric.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Issue a new API key; the old one stops working immediately' })
  rotate(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.rotateKey(actor, id);
  }

  @Delete('devices/:id')
  @RequirePermission({ resource: 'biometric', action: 'manage' })
  @RequirePlatformPermission('erp.attendance.biometric.manage', { scope: 'branch', anyBranch: true })
  remove(@AttendanceUser() actor: AttendancePlatformUser, @Param('id', ParseIntPipe) id: number) {
    return this.svc.removeDevice(actor, id);
  }

  @Get('sync-status')
  @RequirePermission({ resource: 'biometric', action: 'read' })
  @RequirePlatformPermission('erp.attendance.biometric.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Connectivity, backlog and last-sync status of every device, with totals' })
  syncStatus(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.syncStatus(actor);
  }

  @Get('sync-logs')
  @RequirePermission({ resource: 'biometric', action: 'read' })
  @RequirePlatformPermission('erp.attendance.biometric.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Every batch a device pushed, including failed and partial ones' })
  syncLogs(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QuerySyncLogsDto) {
    return this.svc.listSyncLogs(actor, q);
  }

  @Post('mappings/bulk')
  @RequirePermission({ resource: 'biometric', action: 'manage' })
  @RequirePlatformPermission('erp.attendance.biometric.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Map students (by admission no) or employees (by code) to device enrollment ids in bulk' })
  bulkMap(@AttendanceUser() actor: AttendancePlatformUser, @Body() dto: BulkMappingDto) {
    return this.svc.bulkMap(actor, dto);
  }

  @Get('punch-log')
  @RequirePermission({ resource: 'biometric', action: 'read' })
  @RequirePlatformPermission('erp.attendance.biometric.view', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Raw punch log; filter processed=false to see unmatched punches' })
  punchLog(@AttendanceUser() actor: AttendancePlatformUser, @Query() q: QueryPunchesDto) {
    return this.svc.listPunches(actor, q);
  }

  @Post('punch-log/reprocess')
  @RequirePermission({ resource: 'biometric', action: 'manage' })
  @RequirePlatformPermission('erp.attendance.biometric.manage', { scope: 'branch', anyBranch: true })
  @ApiOperation({ summary: 'Retry unmatched punches (after fixing a biometric id on the roster)' })
  reprocess(@AttendanceUser() actor: AttendancePlatformUser) {
    return this.svc.reprocess(actor.institute_id, 1000, actor);
  }
}
